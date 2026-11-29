/**
 * FitNotes iOS Workout JSON Exporter
 * Spec: https://getfitnotes.com/docs/workout-import-export.html
 *
 * FitNotes iOS imports a single workout by pasting this JSON into:
 * (Empty calendar date) -> (...) -> Import Workout
 */

export const FITNOTES_EXERCISE_KIND = Object.freeze({
  REPS_ONLY: 2,
  WEIGHT_REPS: 3,
  TIME_ONLY: 8,
  DISTANCE_TIME: 12,
});

function roundWeight(value) {
  return Math.round(Number(value) * 100) / 100;
}

/**
 * Convert an internal workout structure into a FitNotes iOS workout object.
 *
 * @param {Object} params
 * @param {Array<Object>} params.exercises
 * @param {string} [params.notes]
 * @returns {Object} FitNotes-compatible workout object
 */
export function buildFitNotesWorkout({ exercises, notes } = {}) {
  const workout = {
    type: "workout",
  };

  if (notes) {
    workout.notes = notes;
  }

  workout.exercises = (exercises || []).map((entry) => {
    const unit = entry.unit === "lb" ? "lb" : "kg";
    const kind = entry.kind ?? FITNOTES_EXERCISE_KIND.WEIGHT_REPS;

    const exerciseBlock = {
      name: entry.name,
      category: { name: entry.category },
      kind,
    };

    if (kind === FITNOTES_EXERCISE_KIND.WEIGHT_REPS) {
      exerciseBlock.unit = unit;
    }

    const formatted = {
      exercise: exerciseBlock,
      sets: (entry.sets || []).map((set) => {
        const out = {};

        if (set.weight !== undefined && set.weight !== null) {
          const weightKey = unit === "lb" ? "weightLbs" : "weightKg";
          out[weightKey] = roundWeight(set.weight);
        }
        if (set.reps !== undefined && set.reps !== null) {
          out.reps = Number(set.reps);
        }
        if (set.isWarmup) {
          out.isWarmup = true;
        }
        if (set.rir !== undefined && set.rir !== null) {
          out.rir = Number(set.rir);
        }
        if (set.rpe !== undefined && set.rpe !== null) {
          out.rpe = Number(set.rpe);
        }
        if (set.notes) {
          out.notes = set.notes;
        }

        return out;
      }),
    };

    if (entry.superset) {
      formatted.superset = entry.superset;
    }

    return formatted;
  });

  return workout;
}

/**
 * Format a workout object as a pretty-printed FitNotes JSON string.
 */
export function formatFitNotesJson(workout) {
  return JSON.stringify(buildFitNotesWorkout(workout), null, 2);
}

/**
 * Copy a FitNotes workout JSON string to the clipboard.
 */
export async function copyFitNotesJson(workout) {
  const json = formatFitNotesJson(workout);
  await navigator.clipboard.writeText(json);
  return json;
}
