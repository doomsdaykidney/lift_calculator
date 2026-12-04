/**
 * Training Block Generator (ABABAB — 6 workouts)
 *
 * Workout A: Pull Up (1x15), Flat Barbell Bench Press, Deadlift
 * Workout B: Pull Up (1x15), Overhead Press, Barbell Squat
 *
 * Phases:
 * - Sessions 1 & 2 (High Volume): candidate reps [9, 10]
 * - Sessions 3 & 4 (Medium):      candidate reps [5, 6, 7]
 * - Sessions 5 & 6 (Heavy):       candidate reps [2, 3]
 *
 * For each weighted lift, infers equipment (barbell or dumbbell) from previous
 * workout increments, picks whichever candidate rep count yields a
 * conservatively rounded-down weight whose implied 1RM is closest to the
 * exercise's Training Max, and generates 2 working sets at RPE 8 (2 RIR)
 * followed by 1 AMRAP set (RPE 10 / 0 RIR).
 */

import {
  EQUIPMENT_PROFILES,
  estimateOneRepMaxRaw,
  calcTargetWeight,
  getRepsForRpe,
  calculateTrainingMax,
} from "./calculator.js?v=3";
import { FITNOTES_EXERCISE_KIND, buildFitNotesWorkout } from "./fitnotes.js?v=3";

export const MAIN_LIFTS = Object.freeze([
  "Barbell Squat",
  "Flat Barbell Bench Press",
  "Overhead Press",
  "Deadlift",
]);

export const BLOCK_PHASES = Object.freeze([
  { id: "high-volume", label: "Volume", candidateReps: [9, 10], warmupPcts: [0.5, 0.8] },
  { id: "medium", label: "Middle", candidateReps: [5, 6, 7], warmupPcts: [0.5, 0.75, 0.9] },
  { id: "heavy", label: "Heavy", candidateReps: [2, 3], warmupPcts: [0.5, 0.65, 0.8, 0.9] },
]);

const EMPTY_BARBELL_KG = 20;
const DEADLIFT_FIRST_LOAD_KG = 70;
const WARMUP_ROUND_KG = 10;
const MAX_WARMUP_REPS = 8;
const MAX_WARMUP_RPE = 6; // Strictly below RPE 7

function snapUp(value, step) {
  return Math.round(Math.ceil(value / step - 1e-9) * step * 100) / 100;
}

function hasNonIncreasingJumps(sequence) {
  for (let i = 0; i < sequence.length - 1; i++) {
    const curr = Math.round((sequence[i + 1] - sequence[i]) * 100) / 100;
    if (curr <= 0) {
      return false;
    }
    if (i > 0) {
      const prev = Math.round((sequence[i] - sequence[i - 1]) * 100) / 100;
      if (curr > prev + 1e-9) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Generate barbell warmup sets:
 * - Always starts with an empty barbell (20 kg) when workingWeight > 20 kg.
 * - For Deadlift (when workingWeight > 70 kg), the first loaded warmup is 70 kg.
 * - Uses phase-specific % of working weight rounded to nearest 10 kg.
 * - Enforces monotonically non-increasing weight jumps all the way up to workingWeight,
 *   allowing the final warmup set to use the gym's bar increment (step) if needed.
 * - Keeps each set's RPE below 7 (RPE 6 max) and caps reps at 8.
 */
export function generateWarmupSets({
  exerciseName = "",
  workingWeight,
  trainingMax,
  phase,
  equipment = "barbell",
  step = 1,
}) {
  if (equipment !== "barbell" || !Number.isFinite(workingWeight) || workingWeight <= EMPTY_BARBELL_KG) {
    return [];
  }

  const weights = [EMPTY_BARBELL_KG];
  let pcts = phase.warmupPcts || [];
  const isDeadlift = exerciseName === "Deadlift" && workingWeight > DEADLIFT_FIRST_LOAD_KG;
  const isOverheadPress = exerciseName === "Overhead Press";
  const isBenchPress = exerciseName === "Flat Barbell Bench Press";

  if (isDeadlift) {
    weights.push(DEADLIFT_FIRST_LOAD_KG);
    pcts = pcts.slice(1);
  } else if (isOverheadPress && (phase.id === "medium" || phase.id === "heavy")) {
    // Overhead Press needs one fewer warmup set on medium and heavy sessions
    pcts = pcts.slice(1);
  } else if (isBenchPress && pcts.length > 3) {
    // Cap Bench Press at 3 loaded warmup sets (not including the empty 20 kg bar)
    pcts = [0.5, 0.75, 0.9];
  }

  for (const pct of pcts) {
    const rounded = Math.round((workingWeight * pct) / WARMUP_ROUND_KG) * WARMUP_ROUND_KG;
    if (rounded > weights[weights.length - 1] && rounded < workingWeight) {
      weights.push(rounded);
    }
  }

  // Protect 20 kg (and 70 kg for Deadlift) from being dropped or shifted
  const minProtected = isDeadlift ? 2 : 1;

  for (let iter = 0; iter < 20; iter++) {
    const seq = [...weights, workingWeight];
    if (hasNonIncreasingJumps(seq)) {
      break;
    }

    const diffs = [];
    for (let i = 0; i < seq.length - 1; i++) {
      diffs.push(Math.round((seq[i + 1] - seq[i]) * 100) / 100);
    }

    let badIdx = -1;
    for (let i = 0; i < diffs.length - 1; i++) {
      if (diffs[i + 1] > diffs[i] + 1e-9) {
        badIdx = i;
        break;
      }
    }
    if (badIdx === -1) {
      break;
    }

    // Final jump violation (between last warmup and workingWeight)
    if (badIdx === diffs.length - 2 && weights.length > minProtected) {
      const prevW = weights[weights.length - 2];
      const prevPrevJump = badIdx > 0 ? diffs[badIdx - 1] : Infinity;
      const midpoint = (prevW + workingWeight) / 2;

      // Prefer a 10 kg multiple if it satisfies non-increasing jumps
      const cand10 = snapUp(midpoint, WARMUP_ROUND_KG);
      const jump10Prev = Math.round((cand10 - prevW) * 100) / 100;
      const jump10Last = Math.round((workingWeight - cand10) * 100) / 100;
      if (cand10 < workingWeight && jump10Prev <= prevPrevJump + 1e-9 && jump10Last <= jump10Prev + 1e-9) {
        weights[weights.length - 1] = cand10;
        continue;
      }

      // Otherwise allow the final warmup to snap to the gym's bar increment
      const candStep = snapUp(midpoint, step);
      const jumpStepPrev = Math.round((candStep - prevW) * 100) / 100;
      const jumpStepLast = Math.round((workingWeight - candStep) * 100) / 100;
      if (candStep < workingWeight && jumpStepPrev <= prevPrevJump + 1e-9 && jumpStepLast <= jumpStepPrev + 1e-9) {
        weights[weights.length - 1] = candStep;
        continue;
      }

      // If neither fits under prevPrevJump, drop the second-to-last (or last) unprotected warmup
      const dropIdx = weights.length - 2 >= minProtected ? weights.length - 2 : weights.length - 1;
      weights.splice(dropIdx, 1);
      continue;
    }

    // Interior violation: weights[badIdx + 1] is too close to weights[badIdx]
    const p = badIdx + 1;
    if (p >= minProtected) {
      const cand = weights[p] + WARMUP_ROUND_KG;
      const nextW = seq[p + 1];
      const prevJump = badIdx > 0 ? diffs[badIdx - 1] : Infinity;
      if (cand < nextW && cand - weights[p - 1] <= prevJump + 1e-9) {
        weights[p] = cand;
      } else {
        weights.splice(p, 1);
      }
    } else if (weights.length > minProtected) {
      weights.splice(minProtected, 1);
    } else {
      break;
    }
  }

  return weights.map((weight) => {
    const repsAtRpe6 = getRepsForRpe(MAX_WARMUP_RPE, weight, trainingMax);
    const reps = Math.min(MAX_WARMUP_REPS, Math.max(1, repsAtRpe6));
    return {
      weight,
      reps,
      isWarmup: true,
    };
  });
}

export const WORKOUT_TEMPLATES = Object.freeze({
  A: {
    id: "A",
    label: "Workout A",
    displayName: "Bench & Deadlift",
    exercises: [
      { name: "Pull Up", category: "Back", bodyweightReps: 15 },
      { name: "Flat Barbell Bench Press", shortName: "BP", category: "Chest" },
      { name: "Deadlift", shortName: "DL", category: "Back" },
    ],
  },
  B: {
    id: "B",
    label: "Workout B",
    displayName: "OHP & Squat",
    exercises: [
      { name: "Pull Up", category: "Back", bodyweightReps: 15 },
      { name: "Overhead Press", shortName: "OHP", category: "Shoulders" },
      { name: "Barbell Squat", shortName: "SQ", category: "Legs" },
    ],
  },
});

export const BLOCK_SCHEDULE = Object.freeze([
  { sessionNumber: 1, workoutId: "A", phaseIndex: 0 },
  { sessionNumber: 2, workoutId: "B", phaseIndex: 0 },
  { sessionNumber: 3, workoutId: "A", phaseIndex: 1 },
  { sessionNumber: 4, workoutId: "B", phaseIndex: 1 },
  { sessionNumber: 5, workoutId: "A", phaseIndex: 2 },
  { sessionNumber: 6, workoutId: "B", phaseIndex: 2 },
]);

/**
 * Pick the candidate rep count whose conservatively rounded-down weight
 * produces an implied 1RM closest to the Training Max.
 */
export function selectBestRepTarget(trainingMax, candidateReps, profileId) {
  let best = null;

  for (const reps of candidateReps) {
    const weight = calcTargetWeight(trainingMax, reps, profileId);
    if (weight === null) {
      continue;
    }

    const implied1RM = estimateOneRepMaxRaw(weight, reps);
    if (implied1RM === null) {
      continue;
    }

    const diff = Math.abs(trainingMax - implied1RM);

    if (!best || diff < best.diff) {
      best = {
        reps,
        weight,
        implied1RM,
        diff,
      };
    }
  }

  return best;
}

function getProfileIdForGym(gym, equipment = "barbell") {
  const location = gym === "work" ? "work" : "home";
  const type = equipment === "dumbbell" ? "dumbbell" : "barbell";
  return `${location}-${type}`;
}

/**
 * Generate the full 6-workout ABABAB training block from saved lift summaries.
 *
 * @param {Map<string, { equipment: "barbell"|"dumbbell", recentSessions: Array, selectedDates: Set<string> }>} liftsMap
 * @param {Object} [options]
 * @param {"home"|"work"} [options.gym="home"]
 * @returns {Array<Object>} Array of 6 generated session objects
 */
export function generateTrainingBlock(liftsMap, { gym = "home" } = {}) {
  const workingRpe = 8;

  const liftStats = new Map();

  for (const name of MAIN_LIFTS) {
    const lift = liftsMap.get(name);
    if (!lift) {
      continue;
    }
    liftStats.set(name, {
      equipment: lift.equipment,
      trainingMax: calculateTrainingMax(lift.recentSessions, lift.selectedDates),
    });
  }

  const gymLabel = gym === "work" ? "Work Gym" : "Home Gym";

  // First pass: compute planned exercises for all 6 sessions
  const draftedSessions = BLOCK_SCHEDULE.map(({ sessionNumber, workoutId, phaseIndex }) => {
    const template = WORKOUT_TEMPLATES[workoutId];
    const phase = BLOCK_PHASES[phaseIndex];

    const plannedExercises = template.exercises.map((ex) => {
      if (ex.bodyweightReps) {
        return {
          name: ex.name,
          category: ex.category,
          isBodyweight: true,
          trainingMax: null,
          sets: [{ weight: 0, reps: ex.bodyweightReps }],
          fitNotesEntry: {
            name: ex.name,
            category: ex.category,
            kind: FITNOTES_EXERCISE_KIND.WEIGHT_REPS,
            unit: "kg",
            sets: [{ weight: 0, reps: ex.bodyweightReps }],
          },
        };
      }

      const stats = liftStats.get(ex.name);
      if (!stats || stats.trainingMax === null) {
        return {
          name: ex.name,
          shortName: ex.shortName || ex.name,
          category: ex.category,
          isBodyweight: false,
          missingData: true,
          trainingMax: null,
          sets: [],
          fitNotesEntry: null,
        };
      }

      const profileId = getProfileIdForGym(gym, stats.equipment);
      const target = selectBestRepTarget(stats.trainingMax, phase.candidateReps, profileId);

      if (!target) {
        return {
          name: ex.name,
          shortName: ex.shortName || ex.name,
          category: ex.category,
          isBodyweight: false,
          missingData: true,
          trainingMax: stats.trainingMax,
          sets: [],
          fitNotesEntry: null,
        };
      }

      const subMaxReps = Math.max(1, getRepsForRpe(workingRpe, target.weight, stats.trainingMax));
      const profile = EQUIPMENT_PROFILES[profileId] || EQUIPMENT_PROFILES["home-barbell"];
      const warmupSets = generateWarmupSets({
        exerciseName: ex.name,
        workingWeight: target.weight,
        trainingMax: stats.trainingMax,
        phase,
        equipment: stats.equipment,
        step: profile.step,
      });
      const workingSets = [
        { weight: target.weight, reps: subMaxReps, rpe: workingRpe },
        { weight: target.weight, reps: subMaxReps, rpe: workingRpe },
        { weight: target.weight, reps: target.reps, rpe: 10 },
      ];
      const sets = [...warmupSets, ...workingSets];

      return {
        name: ex.name,
        shortName: ex.shortName || ex.name,
        category: ex.category,
        equipment: stats.equipment,
        isBodyweight: false,
        trainingMax: stats.trainingMax,
        targetWeight: target.weight,
        subMaxReps,
        amrapTargetReps: target.reps,
        implied1RM: target.implied1RM,
        sets,
        fitNotesEntry: {
          name: ex.name,
          category: ex.category,
          kind: FITNOTES_EXERCISE_KIND.WEIGHT_REPS,
          unit: "kg",
          sets,
        },
      };
    });

    const summaryParts = plannedExercises
      .filter((e) => !e.isBodyweight && !e.missingData)
      .map((e) => `${e.shortName} ${e.targetWeight}x${e.subMaxReps},${e.subMaxReps},${e.amrapTargetReps}+`);

    return {
      sessionNumber,
      workoutId,
      workoutLabel: template.label,
      phaseLabel: phase.label,
      title: `${template.displayName} - ${phase.label} Day`,
      gymLabel,
      exercises: plannedExercises,
      condensedLine: `${sessionNumber}${workoutId}: ${summaryParts.join(" | ")}`,
    };
  });

  // Second pass: attach full condensed block notes with current session marked
  return draftedSessions.map((session) => {
    const noteLines = [
      `Block (${gymLabel}):`,
      ...draftedSessions.map((other) => {
        const prefix = other.sessionNumber === session.sessionNumber ? "> " : "  ";
        return `${prefix}${other.condensedLine}`;
      }),
    ];
    const workoutNotes = noteLines.join("\n");

    const fitNotesWorkout = buildFitNotesWorkout({
      notes: workoutNotes,
      exercises: session.exercises
        .filter((e) => e.fitNotesEntry !== null)
        .map((e) => e.fitNotesEntry),
    });

    return {
      ...session,
      notes: workoutNotes,
      fitNotesWorkout,
    };
  });
}
