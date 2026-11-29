/**
 * FitNotes iOS CSV Parser
 * Parses FitNotes CSV exports (15-column or 11-column) entirely client-side.
 */

/**
 * RFC-4180 compliant CSV parser that handles quoted fields, embedded commas,
 * escaped quotes (""), and both CRLF and LF line endings.
 *
 * @param {string} text
 * @returns {string[][]}
 */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  // Strip UTF-8 BOM if present
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (input[i + 1] === "\n") {
        i++;
      }
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

/**
 * Parse a FitNotes CSV string into normalized set records.
 *
 * @param {string} csvText
 * @returns {Array<Object>}
 */
export function parseFitNotesCsv(csvText) {
  const rows = parseCsv(csvText);
  if (rows.length < 2) {
    return [];
  }

  const headers = rows[0].map((h) => h.trim());
  const col = (name) => headers.indexOf(name);

  const idxDate = col("Date");
  const idxExercise = col("Exercise");
  const idxCategory = col("Category");
  const idxWeightKg = col("Weight (kg)");
  const idxWeightLbs = col("Weight (lbs)");
  const idxReps = col("Reps");
  const idxNotes = col("Notes");
  const idxKind = col("Kind");
  const idxRpe = col("RPE");
  const idxRir = col("RIR");
  const idxIsWarmup = col("Is Warmup");

  if (idxDate === -1 || idxExercise === -1 || idxReps === -1) {
    throw new Error("CSV does not look like a FitNotes export (missing required columns).");
  }

  const records = [];

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || r.length === 0 || (r.length === 1 && r[0].trim() === "")) {
      continue;
    }

    const date = (r[idxDate] || "").trim();
    const exercise = (r[idxExercise] || "").trim();
    if (!date || !exercise) {
      continue;
    }

    const weightKg = idxWeightKg !== -1 ? parseFloat(r[idxWeightKg]) || 0 : 0;
    const weightLbs = idxWeightLbs !== -1 ? parseFloat(r[idxWeightLbs]) || 0 : 0;
    const reps = parseInt(r[idxReps], 10) || 0;
    const isWarmup =
      idxIsWarmup !== -1 ? (r[idxIsWarmup] || "").trim().toUpperCase() === "TRUE" : false;

    records.push({
      date,
      exercise,
      category: idxCategory !== -1 ? (r[idxCategory] || "").trim() : "",
      weightKg,
      weightLbs,
      reps,
      notes: idxNotes !== -1 ? (r[idxNotes] || "").trim() : "",
      kind: idxKind !== -1 ? (r[idxKind] || "").trim() : "",
      rpe: idxRpe !== -1 && r[idxRpe] ? parseFloat(r[idxRpe]) : null,
      rir: idxRir !== -1 && r[idxRir] ? parseFloat(r[idxRir]) : null,
      isWarmup,
    });
  }

  return records;
}

/**
 * Group parsed FitNotes records by exercise name and then by date (newest first).
 *
 * @param {Array<Object>} records
 * @returns {Map<string, { name: string, category: string, latestDate: string, sessions: Array<{ date: string, sets: Array<Object> }> }>}
 */
export function groupByExercise(records) {
  const byExercise = new Map();

  for (const rec of records) {
    let entry = byExercise.get(rec.exercise);
    if (!entry) {
      entry = {
        name: rec.exercise,
        category: rec.category,
        latestDate: rec.date,
        sessionsByDate: new Map(),
      };
      byExercise.set(rec.exercise, entry);
    }

    if (rec.date > entry.latestDate) {
      entry.latestDate = rec.date;
      if (rec.category) {
        entry.category = rec.category;
      }
    }

    let sets = entry.sessionsByDate.get(rec.date);
    if (!sets) {
      sets = [];
      entry.sessionsByDate.set(rec.date, sets);
    }
    sets.push(rec);
  }

  // Convert to sorted structure (exercises sorted by most recently trained)
  const sortedEntries = Array.from(byExercise.values()).sort((a, b) =>
    b.latestDate.localeCompare(a.latestDate)
  );

  const result = new Map();
  for (const entry of sortedEntries) {
    const sessions = Array.from(entry.sessionsByDate.entries())
      .map(([date, sets]) => ({ date, sets }))
      .sort((a, b) => b.date.localeCompare(a.date));

    result.set(entry.name, {
      name: entry.name,
      category: entry.category,
      latestDate: entry.latestDate,
      sessions,
    });
  }

  return result;
}
