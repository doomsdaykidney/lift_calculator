/**
 * 6-Session Training Block Generator
 *
 * Alternates Bench & Deadlift days (Pull Up x15, Bench, Deadlift, optional Barbell Row)
 * and OHP & Squat days (Pull Up x15, OHP, Squat), starting on either day.
 *
 * Phases:
 * - Sessions 1 & 2 (Volume): candidate reps [9, 10]
 * - Sessions 3 & 4 (Middle): candidate reps [5, 6, 7]
 * - Sessions 5 & 6 (Heavy):  candidate reps [2, 3]
 *
 * For each weighted lift, infers equipment (barbell or dumbbell) from previous
 * workout increments, picks whichever candidate rep count yields a
 * conservatively rounded-down weight whose implied 1RM is closest to the
 * exercise's Training Max, adds plate-friendly non-increasing warmups, and
 * generates 2 working sets at configurable RPE (6–9, default 8) followed by
 * 1 AMRAP set at RPE 10 (or AMRAP-only for Deadlift when Barbell Row is enabled).
 */

import {
  EQUIPMENT_PROFILES,
  estimateOneRepMaxRaw,
  calcTargetWeight,
  maxRepsCalc,
  getRepsForRpe,
  calculateTrainingMax,
} from "./calculator.js?v=44";
import { FITNOTES_EXERCISE_KIND, buildFitNotesWorkout } from "./fitnotes.js?v=3";

export const MAIN_LIFTS = Object.freeze([
  "Barbell Squat",
  "Flat Barbell Bench Press",
  "Overhead Press",
  "Deadlift",
]);

export const OPTIONAL_LIFTS = Object.freeze(["Barbell Row"]);

export const ALL_TRACKED_LIFTS = Object.freeze([...MAIN_LIFTS, ...OPTIONAL_LIFTS]);

export const LIFT_DISPLAY_NAMES = Object.freeze({
  "Barbell Squat": "Squat",
  "Flat Barbell Bench Press": "Bench",
  "Overhead Press": "OHP",
  Deadlift: "Deadlift",
  "Barbell Row": "Barbell Row",
  "Pull Up": "Pull Up",
});

export function getLiftDisplayName(name) {
  return LIFT_DISPLAY_NAMES[name] || name;
}

export const BLOCK_PHASES = Object.freeze([
  { id: "high-volume", label: "Volume", candidateReps: [9, 10], warmupPcts: [0.5, 0.8] },
  { id: "medium", label: "Middle", candidateReps: [5, 6, 7], warmupPcts: [0.5, 0.75, 0.9] },
  { id: "heavy", label: "Heavy", candidateReps: [2, 3], warmupPcts: [0.5, 0.65, 0.8, 0.9] },
]);

const EMPTY_BARBELL_KG = 20;
const DEADLIFT_FIRST_LOAD_KG = 70;
const OHP_MIN_WARMUP_GAP_KG = 5;
const DEFAULT_MIN_WARMUP_GAP_KG = 10;
const WARMUP_ROUND_KG = 10;
const MAX_WARMUP_REPS = 8;
const MAX_WARMUP_RPE = 6; // Strictly below RPE 7

function snapUp(value, step) {
  return Math.round(Math.ceil(value / step - 1e-9) * step * 100) / 100;
}

/**
 * Find the easiest-to-load final warmup weight that satisfies:
 * - midpoint <= cand <= maxWarmupWeight
 * - (cand - prevW) <= prevPrevJump  and  (workingWeight - cand) <= (cand - prevW)
 * - loadable on the gym's bar (multiple of step)
 *
 * Priority:
 * 1. Multiple of 10 kg (ends in 0)
 * 2. Matches workingWeight's last digit (workingWeight - 10*k, so final jump is +10 kg)
 * 3. Multiple of 5 kg (ends in 5)
 * 4. Fallback: smallest multiple of `step` at or above midpoint
 */
function pickNiceFinalWarmup({ prevW, workingWeight, maxWarmupWeight, prevPrevJump, step }) {
  const midpoint = (prevW + workingWeight) / 2;
  const upperBound = Math.min(maxWarmupWeight, prevW + prevPrevJump);

  const isValidCandidate = (cand) => {
    if (!Number.isFinite(cand)) return false;
    if (cand < midpoint - 1e-9 || cand > upperBound + 1e-9) return false;
    if (cand <= prevW + 1e-9 || cand >= workingWeight - 1e-9) return false;
    // Must be loadable with this gym's increment
    const steps = cand / step;
    if (Math.abs(steps - Math.round(steps)) > 1e-6) return false;
    const jumpPrev = Math.round((cand - prevW) * 100) / 100;
    const jumpLast = Math.round((workingWeight - cand) * 100) / 100;
    return jumpPrev <= prevPrevJump + 1e-9 && jumpLast <= jumpPrev + 1e-9;
  };

  // 1. Multiple of 10 kg
  const cand10 = snapUp(midpoint, 10);
  if (isValidCandidate(cand10)) {
    return cand10;
  }

  // 2. Match workingWeight's trailing digit(s): workingWeight - 10 * k
  const maxK = Math.floor((workingWeight - midpoint + 1e-9) / 10);
  for (let k = maxK; k >= 1; k--) {
    const candMatch = Math.round((workingWeight - k * 10) * 100) / 100;
    if (isValidCandidate(candMatch)) {
      return candMatch;
    }
  }

  // 3. Multiple of 5 kg
  const cand5 = snapUp(midpoint, 5);
  if (isValidCandidate(cand5)) {
    return cand5;
  }

  // 4. Fallback to gym bar increment
  const candStep = snapUp(midpoint, step);
  if (isValidCandidate(candStep)) {
    return candStep;
  }

  return null;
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
  const isLightBarbell =
    exerciseName === "Overhead Press" || exerciseName === "Barbell Row";
  const isOverheadPress = exerciseName === "Overhead Press";
  const isBenchPress = exerciseName === "Flat Barbell Bench Press";

  // Enforce minimum gap below working weight (5 kg for OHP, 10 kg for all other lifts)
  const minWarmupGapKg = isOverheadPress ? OHP_MIN_WARMUP_GAP_KG : DEFAULT_MIN_WARMUP_GAP_KG;
  const maxWarmupWeight = Math.round((workingWeight - minWarmupGapKg) * 100) / 100;

  if (isDeadlift) {
    if (DEADLIFT_FIRST_LOAD_KG <= maxWarmupWeight + 1e-9) {
      weights.push(DEADLIFT_FIRST_LOAD_KG);
    }
    pcts = pcts.slice(1);
  } else if (isLightBarbell && (phase.id === "medium" || phase.id === "heavy")) {
    // Overhead Press and Barbell Row need one fewer warmup set on middle and heavy sessions
    pcts = pcts.slice(1);
  } else if (isBenchPress && pcts.length > 3) {
    // Cap Bench Press at 3 loaded warmup sets (not including the empty 20 kg bar)
    pcts = [0.5, 0.75, 0.9];
  }

  for (const pct of pcts) {
    const rounded = Math.round((workingWeight * pct) / WARMUP_ROUND_KG) * WARMUP_ROUND_KG;
    if (rounded > weights[weights.length - 1] && rounded <= maxWarmupWeight + 1e-9) {
      weights.push(rounded);
    }
  }

  // Protect 20 kg (and 70 kg for Deadlift) from being dropped or shifted
  const minProtected =
    isDeadlift && weights.length >= 2 && weights[1] === DEADLIFT_FIRST_LOAD_KG ? 2 : 1;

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

      const niceCand = pickNiceFinalWarmup({
        prevW,
        workingWeight,
        maxWarmupWeight,
        prevPrevJump,
        step,
      });

      if (niceCand !== null) {
        weights[weights.length - 1] = niceCand;
        continue;
      }

      // If nothing fits under prevPrevJump, drop the second-to-last (or last) unprotected warmup
      const dropIdx = weights.length - 2 >= minProtected ? weights.length - 2 : weights.length - 1;
      weights.splice(dropIdx, 1);
      continue;
    }

    // Interior violation: weights[badIdx + 1] is too close to weights[badIdx]
    const p = badIdx + 1;
    if (p >= minProtected) {
      const cand = weights[p] + WARMUP_ROUND_KG;
      const nextW = seq[p + 1];
      const upper = p === weights.length - 1 ? maxWarmupWeight : nextW - 1e-9;
      const prevJump = badIdx > 0 ? diffs[badIdx - 1] : Infinity;
      if (cand <= upper + 1e-9 && cand - weights[p - 1] <= prevJump + 1e-9) {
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
  bench: {
    id: "bench",
    displayName: "Bench & Deadlift",
    exercises: [
      { name: "Pull Up", category: "Back", bodyweightReps: 15 },
      { name: "Flat Barbell Bench Press", shortName: "Bench", category: "Chest" },
      { name: "Deadlift", shortName: "DL", category: "Back" },
    ],
  },
  ohp: {
    id: "ohp",
    displayName: "OHP & Squat",
    exercises: [
      { name: "Pull Up", category: "Back", bodyweightReps: 15 },
      { name: "Overhead Press", shortName: "OHP", category: "Shoulders" },
      { name: "Barbell Squat", shortName: "Squat", category: "Legs" },
    ],
  },
});

function buildBlockSchedule(startWith = "bench") {
  const pair = startWith === "ohp" ? ["ohp", "bench"] : ["bench", "ohp"];
  const schedule = [];
  let sessionNumber = 1;
  for (let phaseIndex = 0; phaseIndex < BLOCK_PHASES.length; phaseIndex++) {
    for (const workoutId of pair) {
      schedule.push({ sessionNumber, workoutId, phaseIndex });
      sessionNumber++;
    }
  }
  return schedule;
}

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
 * Generate the full 6-workout training block from saved lift summaries.
 *
 * @param {Map<string, { equipment: "barbell"|"dumbbell", recentSessions: Array, selectedDates: Set<string> }>} liftsMap
 * @param {Object} [options]
 * @param {"home"|"work"} [options.gym="home"]
 * @param {boolean} [options.includeRows=false]
 * @param {"bench"|"ohp"} [options.startWith="bench"]
 * @param {6|7|8|9} [options.workingRpe=8]
 * @param {boolean} [options.matchFinalSetReps=false]
 * @returns {Array<Object>} Array of 6 generated session objects
 */
export function generateTrainingBlock(
  liftsMap,
  {
    gym = "home",
    includeRows = false,
    startWith = "bench",
    workingRpe = 8,
    matchFinalSetReps = false,
  } = {}
) {
  const validRpe = [6, 7, 8, 9].includes(Number(workingRpe)) ? Number(workingRpe) : 8;

  const liftStats = new Map();

  for (const name of ALL_TRACKED_LIFTS) {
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
  const schedule = buildBlockSchedule(startWith);

  return schedule.map(({ sessionNumber, workoutId, phaseIndex }) => {
    const template = WORKOUT_TEMPLATES[workoutId];
    const phase = BLOCK_PHASES[phaseIndex];

    const templateExercises =
      workoutId === "bench" && includeRows
        ? [
            ...template.exercises,
            { name: "Barbell Row", shortName: "Row", category: "Back" },
          ]
        : template.exercises;

    const displayName =
      workoutId === "bench" && includeRows
        ? "Bench, Deadlift & Row"
        : template.displayName;

    const plannedExercises = templateExercises.map((ex) => {
      if (ex.bodyweightReps) {
        return {
          name: ex.name,
          displayName: getLiftDisplayName(ex.name),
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
          displayName: getLiftDisplayName(ex.name),
          shortName: ex.shortName || getLiftDisplayName(ex.name),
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
          displayName: getLiftDisplayName(ex.name),
          shortName: ex.shortName || getLiftDisplayName(ex.name),
          category: ex.category,
          isBodyweight: false,
          missingData: true,
          trainingMax: stats.trainingMax,
          sets: [],
          fitNotesEntry: null,
        };
      }

      const maxReps = maxRepsCalc(stats.trainingMax, target.weight);
      const subMaxReps = Math.max(1, getRepsForRpe(validRpe, target.weight, stats.trainingMax));
      const actualWorkingRpe = Math.min(10, 10 - Math.max(0, maxReps - subMaxReps));
      const profile = EQUIPMENT_PROFILES[profileId] || EQUIPMENT_PROFILES["home-barbell"];
      const warmupSets = generateWarmupSets({
        exerciseName: ex.name,
        workingWeight: target.weight,
        trainingMax: stats.trainingMax,
        phase,
        equipment: stats.equipment,
        step: profile.step,
      });

      const finalSetReps = matchFinalSetReps ? subMaxReps : target.reps;
      const finalSet = matchFinalSetReps
        ? { weight: target.weight, reps: finalSetReps, notes: "AMRAP" }
        : { weight: target.weight, reps: finalSetReps, rpe: 10 };

      const amrapOnly = includeRows && ex.name === "Deadlift";
      const workingSets = amrapOnly
        ? [finalSet]
        : [
            { weight: target.weight, reps: subMaxReps, rpe: actualWorkingRpe },
            { weight: target.weight, reps: subMaxReps, rpe: actualWorkingRpe },
            finalSet,
          ];
      const sets = [...warmupSets, ...workingSets];

      return {
        name: ex.name,
        displayName: getLiftDisplayName(ex.name),
        shortName: ex.shortName || getLiftDisplayName(ex.name),
        category: ex.category,
        equipment: stats.equipment,
        isBodyweight: false,
        amrapOnly,
        trainingMax: stats.trainingMax,
        targetWeight: target.weight,
        subMaxReps,
        workingRpe: actualWorkingRpe,
        amrapTargetReps: finalSetReps,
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

    const noteLines = [`${displayName} - ${phase.label} Day (${gymLabel})`];
    for (const e of plannedExercises) {
      if (e.isBodyweight || e.missingData) {
        continue;
      }
      const setsStr = e.amrapOnly
        ? `${e.targetWeight}kg x ${e.amrapTargetReps}+`
        : `${e.targetWeight}kg x ${e.subMaxReps},${e.subMaxReps},${e.amrapTargetReps}+`;
      const tmStr = e.trainingMax !== null ? ` (TM ${e.trainingMax.toFixed(2)}kg)` : "";
      noteLines.push(`${e.displayName}: ${setsStr}${tmStr}`);
    }
    const workoutNotes = noteLines.join("\n");

    const fitNotesWorkout = buildFitNotesWorkout({
      notes: workoutNotes,
      exercises: plannedExercises
        .filter((e) => e.fitNotesEntry !== null)
        .map((e) => e.fitNotesEntry),
    });

    return {
      sessionNumber,
      workoutId,
      phaseLabel: phase.label,
      title: `${displayName} - ${phase.label} Day`,
      gymLabel,
      notes: workoutNotes,
      exercises: plannedExercises,
      fitNotesWorkout,
    };
  });
}
