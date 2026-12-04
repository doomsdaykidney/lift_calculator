/**
 * 1RM & Training Max Calculator (Brzycki formula)
 * Ported from Google Sheets App Script (code.gs) with conservative downward
 * rounding across home and work gym equipment profiles.
 */

export const EQUIPMENT_PROFILES = Object.freeze({
  "home-barbell": {
    id: "home-barbell",
    label: "Home Barbell (1 kg)",
    step: 1,
    min: 0,
    max: Infinity,
  },
  "home-dumbbell": {
    id: "home-dumbbell",
    label: "Home Dumbbells (4–41.5 kg, 1.5 kg)",
    step: 1.5,
    min: 4,
    max: 41.5,
  },
  "work-barbell": {
    id: "work-barbell",
    label: "Work Gym Barbell (2.5 kg)",
    step: 2.5,
    min: 0,
    max: Infinity,
  },
  "work-dumbbell": {
    id: "work-dumbbell",
    label: "Work Gym Dumbbells (2.5 kg)",
    step: 2.5,
    min: 0,
    max: Infinity,
  },
});

/**
 * Raw Brzycki estimated 1RM (unrounded).
 * Returns null if weight <= 0 or reps outside valid Brzycki range (1..36).
 */
export function estimateOneRepMaxRaw(weight, reps) {
  if (!Number.isFinite(weight) || !Number.isFinite(reps)) {
    return null;
  }
  if (weight <= 0 || reps < 1 || reps >= 37) {
    return null;
  }
  return weight * (36 / (37 - reps));
}

/**
 * Floored Brzycki estimated 1RM (matches code.gs estimateOneRepMax).
 */
export function estimateOneRepMax(weight, reps) {
  const raw = estimateOneRepMaxRaw(weight, reps);
  return raw === null ? null : Math.floor(raw);
}

/**
 * Raw weight for a target rep count given a 1RM (Brzycki inverse).
 */
export function repMaxCalc(oneRepMax, numReps) {
  return (oneRepMax * (37 - numReps)) / 36;
}

/**
 * Max reps achievable at a given weight and 1RM.
 */
export function maxRepsCalc(oneRepMax, weight) {
  if (!oneRepMax || oneRepMax <= 0) {
    return 0;
  }
  const maxReps = (37 * oneRepMax - 36 * weight) / oneRepMax;
  return Math.floor(maxReps);
}

/**
 * Target reps for a given RPE, weight, and 1RM.
 */
export function getRepsForRpe(rpe, weight, oneRepMax) {
  const repsInReserve = 10 - rpe;
  const maxReps = maxRepsCalc(oneRepMax, weight);
  return Math.floor(maxReps - repsInReserve);
}

/**
 * Conservatively round a weight DOWN to the nearest available increment
 * for the selected equipment profile.
 * Returns null if the weight falls outside the equipment's usable range.
 */
export function roundWeightDown(weight, profileId = "home-barbell") {
  const profile = EQUIPMENT_PROFILES[profileId] || EQUIPMENT_PROFILES["home-barbell"];

  if (!Number.isFinite(weight) || weight < profile.min) {
    return null;
  }

  const steps = Math.floor((weight - profile.min) / profile.step + 1e-9);
  const rounded = Math.round((profile.min + steps * profile.step) * 100) / 100;

  if (rounded < profile.min || rounded > profile.max) {
    return null;
  }

  return rounded;
}

/**
 * Calculate the conservatively rounded target weight for a given 1RM,
 * rep count, and equipment profile.
 */
export function calcTargetWeight(oneRepMax, numReps, profileId = "home-barbell") {
  const rawWeight = repMaxCalc(oneRepMax, numReps);
  return roundWeightDown(rawWeight, profileId);
}

/**
 * Infer whether an exercise uses a barbell or dumbbells based on its
 * historical weight increments (with exercise name as tie-breaker for 2.5 kg steps).
 *
 * @param {Object} exerciseData - Entry from parser.groupByExercise()
 * @returns {"barbell"|"dumbbell"}
 */
export function inferEquipmentType(exerciseData) {
  if (!exerciseData || !Array.isArray(exerciseData.sessions)) {
    return "barbell";
  }

  const weights = new Set();

  for (const session of exerciseData.sessions) {
    for (const set of session.sets) {
      if (set.weightKg > 0) {
        weights.add(Math.round(set.weightKg * 100) / 100);
      }
    }
  }

  const sorted = Array.from(weights).sort((a, b) => a - b);

  // Strong signal for home adjustable dumbbells (4..41.5 kg in 1.5 kg steps):
  // any weight strictly on the 4 + 1.5k grid that is not a 1 kg or 2.5 kg multiple
  const hasHomeDumbbellSignature = sorted.some((w) => {
    if (w < 4 || w > 41.5) return false;
    const onDumbbellGrid = Math.abs((w - 4) / 1.5 - Math.round((w - 4) / 1.5)) < 1e-6;
    const isWholeOrTwoPointFive = Math.abs(w % 1) < 1e-6 || Math.abs(w % 2.5) < 1e-6;
    return onDumbbellGrid && !isWholeOrTwoPointFive;
  });

  if (hasHomeDumbbellSignature) {
    return "dumbbell";
  }

  // Inspect smallest positive increment between distinct weights used
  let minStep = Infinity;
  for (let i = 1; i < sorted.length; i++) {
    const diff = Math.round((sorted[i] - sorted[i - 1]) * 100) / 100;
    if (diff > 0 && diff < minStep) {
      minStep = diff;
    }
  }

  if (Math.abs(minStep - 1.5) < 1e-6) {
    return "dumbbell";
  }

  if (Math.abs(minStep - 1) < 1e-6 || Math.abs(minStep - 1.25) < 1e-6) {
    return "barbell";
  }

  // Fallback for ambiguous 2.5 kg steps or single-weight histories
  if (/\b(dumbbell|db)\b/i.test(exerciseData.name)) {
    return "dumbbell";
  }

  return "barbell";
}

/**
 * Get the recent valid sessions (best weighted set per day, newest first)
 * for an exercise.
 *
 * @param {Object} exerciseData - Entry from parser.groupByExercise()
 * @param {number} [limit=5]
 * @returns {Array<{ date: string, bestSet: Object, estimated1RM: number }>}
 */
export function getRecentBestSessions(exerciseData, limit = 5) {
  if (!exerciseData || !Array.isArray(exerciseData.sessions)) {
    return [];
  }

  const results = [];

  for (const session of exerciseData.sessions) {
    let bestSet = null;
    let best1RM = -Infinity;

    for (const set of session.sets) {
      const est = estimateOneRepMaxRaw(set.weightKg, set.reps);
      if (est !== null && est > best1RM) {
        best1RM = est;
        bestSet = set;
      }
    }

    if (bestSet !== null) {
      results.push({
        date: session.date,
        bestSet,
        estimated1RM: best1RM,
      });
      if (results.length >= limit) {
        break;
      }
    }
  }

  return results;
}

/**
 * Get all valid daily best sessions (chronological, oldest first) within the
 * last `days` days relative to `referenceDate`, plus up to `leadInCount`
 * preceding sessions so moving averages and anomaly detection have warm history
 * at the left edge of the chart.
 *
 * @param {Object} exerciseData - Entry from parser.groupByExercise()
 * @param {number} [days=90]
 * @param {string} [referenceDate] - YYYY-MM-DD
 * @param {number} [leadInCount=8]
 * @returns {Array<{ date: string, weightKg: number, reps: number, estimated1RM: number }>}
 */
export function getRecentHistoryWindow(
  exerciseData,
  days = 90,
  referenceDate = null,
  leadInCount = 8
) {
  if (!exerciseData || !Array.isArray(exerciseData.sessions) || exerciseData.sessions.length === 0) {
    return [];
  }

  const refStr = referenceDate || exerciseData.latestDate || exerciseData.sessions[0].date;
  const refMs = Date.parse(`${refStr}T00:00:00Z`);
  const cutoffMs = Number.isFinite(refMs) ? refMs - days * 86400000 : -Infinity;

  const points = [];
  let leadInCollected = 0;

  for (const session of exerciseData.sessions) {
    const sessionMs = Date.parse(`${session.date}T00:00:00Z`);
    const isBeforeWindow = Number.isFinite(sessionMs) && sessionMs < cutoffMs;
    if (isBeforeWindow && leadInCollected >= leadInCount) {
      break; // sessions are sorted newest-first
    }

    let best1RM = -Infinity;
    let bestSet = null;
    for (const set of session.sets) {
      const est = estimateOneRepMaxRaw(set.weightKg, set.reps);
      if (est !== null && est > best1RM) {
        best1RM = est;
        bestSet = set;
      }
    }

    if (bestSet !== null) {
      points.push({
        date: session.date,
        weightKg: bestSet.weightKg,
        reps: bestSet.reps,
        estimated1RM: Math.round(best1RM * 100) / 100,
      });
      if (isBeforeWindow) {
        leadInCollected++;
      }
    }
  }

  return points.reverse(); // chronological (oldest -> newest)
}

/**
 * Calculate Training Max as the average of the selected sessions' estimated 1RMs.
 *
 * @param {Array<{ date: string, estimated1RM: number }>} sessions
 * @param {Set<string>} selectedDates
 * @returns {number|null}
 */
export function calculateTrainingMax(sessions, selectedDates) {
  const included = sessions.filter((s) => selectedDates.has(s.date));
  if (included.length === 0) {
    return null;
  }
  return included.reduce((sum, s) => sum + s.estimated1RM, 0) / included.length;
}
