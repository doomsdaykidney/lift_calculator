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
  estimateOneRepMaxRaw,
  calcTargetWeight,
  getRepsForRpe,
  inferEquipmentType,
  getRecentBestSessions,
  calculateTrainingMax,
} from "./calculator.js";
import { FITNOTES_EXERCISE_KIND, buildFitNotesWorkout } from "./fitnotes.js";

export const MAIN_LIFTS = Object.freeze([
  "Barbell Squat",
  "Flat Barbell Bench Press",
  "Overhead Press",
  "Deadlift",
]);

export const BLOCK_PHASES = Object.freeze([
  { id: "high-volume", label: "High Volume", candidateReps: [9, 10] },
  { id: "medium", label: "Medium", candidateReps: [5, 6, 7] },
  { id: "heavy", label: "Heavy", candidateReps: [2, 3] },
]);

export const WORKOUT_TEMPLATES = Object.freeze({
  A: {
    id: "A",
    label: "Workout A",
    exercises: [
      { name: "Pull Up", category: "Back", bodyweightReps: 15 },
      { name: "Flat Barbell Bench Press", category: "Chest" },
      { name: "Deadlift", category: "Back" },
    ],
  },
  B: {
    id: "B",
    label: "Workout B",
    exercises: [
      { name: "Pull Up", category: "Back", bodyweightReps: 15 },
      { name: "Overhead Press", category: "Shoulders" },
      { name: "Barbell Squat", category: "Legs" },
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
 * Generate the full 6-workout ABABAB training block from parsed FitNotes exercises.
 *
 * @param {Map<string, Object>} exercisesMap - Output of parser.groupByExercise()
 * @param {Object} [options]
 * @param {"home"|"work"} [options.gym="home"]
 * @param {Map<string, Set<string>>} [options.selectedDatesByExercise]
 * @returns {Array<Object>} Array of 6 generated session objects
 */
export function generateTrainingBlock(
  exercisesMap,
  { gym = "home", selectedDatesByExercise = new Map() } = {}
) {
  const workingRpe = 8;
  const rir = 2;

  const liftStats = new Map();

  for (const name of MAIN_LIFTS) {
    const data = exercisesMap.get(name);
    if (!data) {
      continue;
    }
    const recentSessions = getRecentBestSessions(data, 5);
    const selectedDates =
      selectedDatesByExercise.get(name) ||
      new Set(recentSessions.slice(0, 3).map((s) => s.date));

    liftStats.set(name, {
      equipment: inferEquipmentType(data),
      trainingMax: calculateTrainingMax(recentSessions, selectedDates),
    });
  }

  return BLOCK_SCHEDULE.map(({ sessionNumber, workoutId, phaseIndex }) => {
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
          category: ex.category,
          isBodyweight: false,
          missingData: true,
          trainingMax: stats.trainingMax,
          sets: [],
          fitNotesEntry: null,
        };
      }

      const subMaxReps = Math.max(1, getRepsForRpe(workingRpe, target.weight, stats.trainingMax));
      const sets = [
        { weight: target.weight, reps: subMaxReps, rpe: workingRpe, rir },
        { weight: target.weight, reps: subMaxReps, rpe: workingRpe, rir },
        { weight: target.weight, reps: target.reps, rpe: 10, rir: 0, notes: "AMRAP" },
      ];

      return {
        name: ex.name,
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

    const gymLabel = gym === "work" ? "Work Gym" : "Home Gym";
    const workoutNotes = `Session ${sessionNumber} - ${template.label} (${phase.label}, ${gymLabel})`;

    const fitNotesWorkout = buildFitNotesWorkout({
      notes: workoutNotes,
      exercises: plannedExercises
        .filter((e) => e.fitNotesEntry !== null)
        .map((e) => e.fitNotesEntry),
    });

    return {
      sessionNumber,
      workoutId,
      workoutLabel: template.label,
      phaseLabel: phase.label,
      gymLabel,
      notes: workoutNotes,
      exercises: plannedExercises,
      fitNotesWorkout,
    };
  });
}
