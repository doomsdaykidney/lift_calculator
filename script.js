import { parseFitNotesCsv, groupByExercise } from "./parser.js?v=3";
import {
  inferEquipmentType,
  getRecentBestSessions,
  calculateTrainingMax,
} from "./calculator.js?v=3";
import { MAIN_LIFTS, generateTrainingBlock } from "./program.js?v=13";

const csvFileInput = document.getElementById("csv-file");
const uploadStatus = document.getElementById("upload-status");
const clearDataBtn = document.getElementById("clear-data-btn");
const summarySection = document.getElementById("summary-section");
const summaryExercisesContainer = document.getElementById("summary-exercises");
const blockSection = document.getElementById("block-section");
const blockSessionsContainer = document.getElementById("block-sessions");
const helpOpenBtn = document.getElementById("help-open-btn");
const helpCloseBtn = document.getElementById("help-close-btn");
const helpDialog = document.getElementById("help-dialog");

const STORAGE_KEY = "lift_calculator_state_v1";
const DEFAULT_RECENT_SELECTED = 3;
const RECENT_DISPLAY_LIMIT = 5;

const state = {
  // Map<exerciseName, { equipment, recentSessions, selectedDates: Set<string> }>
  lifts: new Map(),
  meta: null,
};

function formatNum(value, decimals = 2) {
  return Number(value).toFixed(decimals);
}

/**
 * Format an ISO date string (YYYY-MM-DD) for display as DD-MM-YYYY.
 */
function formatDate(isoDate) {
  const parts = String(isoDate).split("-");
  if (parts.length !== 3) {
    return isoDate;
  }
  const [year, month, day] = parts;
  return `${day}-${month}-${year}`;
}

/**
 * Format an ISO timestamp for display as DD-MM-YYYY HH:MM.
 */
function formatTimestamp(isoTimestamp) {
  const d = new Date(isoTimestamp);
  if (Number.isNaN(d.getTime())) {
    return "";
  }
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function saveState() {
  try {
    const liftsObj = {};
    for (const [name, lift] of state.lifts.entries()) {
      liftsObj[name] = {
        equipment: lift.equipment,
        recentSessions: lift.recentSessions.map((s) => ({
          date: s.date,
          bestSet: {
            weightKg: s.bestSet.weightKg,
            reps: s.bestSet.reps,
          },
          estimated1RM: s.estimated1RM,
        })),
        selectedDates: Array.from(lift.selectedDates),
      };
    }

    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        meta: state.meta,
        lifts: liftsObj,
      })
    );
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

function loadSavedState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return false;
    }

    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.lifts) {
      return false;
    }

    state.lifts.clear();
    for (const [name, lift] of Object.entries(parsed.lifts)) {
      state.lifts.set(name, {
        equipment: lift.equipment === "dumbbell" ? "dumbbell" : "barbell",
        recentSessions: Array.isArray(lift.recentSessions) ? lift.recentSessions : [],
        selectedDates: new Set(Array.isArray(lift.selectedDates) ? lift.selectedDates : []),
      });
    }
    state.meta = parsed.meta || null;

    return state.lifts.size > 0;
  } catch {
    return false;
  }
}

function clearSavedState() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
  state.lifts.clear();
  state.meta = null;
  csvFileInput.value = "";
  uploadStatus.classList.remove("error");
  uploadStatus.textContent = "No file loaded yet.";
  clearDataBtn.classList.add("hidden");
  summarySection.classList.add("hidden");
  blockSection.classList.add("hidden");
}

function buildLiftsFromParsed(exercisesMap) {
  state.lifts.clear();

  for (const name of MAIN_LIFTS) {
    const data = exercisesMap.get(name);
    if (!data) {
      continue;
    }
    const recentSessions = getRecentBestSessions(data, RECENT_DISPLAY_LIMIT);
    const selectedDates = new Set(
      recentSessions.slice(0, DEFAULT_RECENT_SELECTED).map((s) => s.date)
    );
    state.lifts.set(name, {
      equipment: inferEquipmentType(data),
      recentSessions,
      selectedDates,
    });
  }
}

function renderRecentSummary() {
  if (state.lifts.size === 0) {
    summarySection.classList.add("hidden");
    return;
  }

  summarySection.classList.remove("hidden");
  clearDataBtn.classList.remove("hidden");
  summaryExercisesContainer.innerHTML = "";

  for (const name of MAIN_LIFTS) {
    const lift = state.lifts.get(name);
    const card = document.createElement("article");
    card.className = "summary-card";

    const header = document.createElement("div");
    header.className = "summary-card-header";

    const titleGroup = document.createElement("div");
    titleGroup.className = "summary-title-group";

    const title = document.createElement("h3");
    title.textContent = name;
    titleGroup.appendChild(title);

    if (!lift || lift.recentSessions.length === 0) {
      header.appendChild(titleGroup);
      const emptyMsg = document.createElement("p");
      emptyMsg.className = "hint";
      emptyMsg.textContent = "No weighted sessions found in this CSV.";
      card.append(header, emptyMsg);
      summaryExercisesContainer.appendChild(card);
      continue;
    }

    const eqBadge = document.createElement("span");
    eqBadge.className = "badge";
    eqBadge.textContent = lift.equipment === "dumbbell" ? "Dumbbell" : "Barbell";
    titleGroup.appendChild(eqBadge);

    const trainingMax = calculateTrainingMax(lift.recentSessions, lift.selectedDates);

    const tmEl = document.createElement("span");
    tmEl.className = "summary-tm";
    tmEl.textContent =
      trainingMax === null ? "TM: —" : `TM: ${formatNum(trainingMax, 2)} kg`;

    header.append(titleGroup, tmEl);

    const tableWrap = document.createElement("div");
    tableWrap.className = "table-wrap";

    const table = document.createElement("table");
    table.className = "data-table";
    table.innerHTML = `
      <thead>
        <tr>
          <th>Use</th>
          <th>Date</th>
          <th>Best Set</th>
          <th>Est. 1RM</th>
        </tr>
      </thead>
    `;

    const tbody = document.createElement("tbody");

    for (const session of lift.recentSessions) {
      const isSelected = lift.selectedDates.has(session.date);
      const tr = document.createElement("tr");
      if (!isSelected) {
        tr.classList.add("unselected");
      }

      const displayDate = formatDate(session.date);

      const tdCheck = document.createElement("td");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "session-checkbox";
      checkbox.checked = isSelected;
      checkbox.setAttribute("aria-label", `Use ${name} session on ${displayDate}`);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) {
          lift.selectedDates.add(session.date);
        } else {
          lift.selectedDates.delete(session.date);
        }
        saveState();
        renderRecentSummary();
        renderTrainingBlock();
      });
      tdCheck.appendChild(checkbox);

      const tdDate = document.createElement("td");
      tdDate.textContent = displayDate;

      const tdBest = document.createElement("td");
      tdBest.textContent = `${session.bestSet.weightKg} kg × ${session.bestSet.reps}`;

      const tdEst = document.createElement("td");
      tdEst.textContent = `${formatNum(session.estimated1RM, 2)} kg`;

      tr.append(tdCheck, tdDate, tdBest, tdEst);
      tbody.appendChild(tr);
    }

    table.appendChild(tbody);
    tableWrap.appendChild(table);
    card.append(header, tableWrap);
    summaryExercisesContainer.appendChild(card);
  }
}

function createCopyButton(label, jsonString, extraClass = "") {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = extraClass ? `copy-button ${extraClass}` : "copy-button";
  btn.textContent = label;
  btn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(jsonString);
      btn.textContent = "Copied!";
      btn.classList.add("copied");
      setTimeout(() => {
        btn.textContent = label;
        btn.classList.remove("copied");
      }, 2000);
    } catch {
      btn.textContent = "Clipboard blocked";
    }
  });
  return btn;
}

function buildSetTable(exercise, gymClass) {
  const table = document.createElement("table");
  table.className = `set-table ${gymClass}`;
  table.innerHTML = `
    <thead>
      <tr>
        <th>Weight</th>
        <th>Reps</th>
      </tr>
    </thead>
  `;

  const tbody = document.createElement("tbody");

  for (let i = 0; i < exercise.sets.length; i++) {
    const set = exercise.sets[i];
    const nextSet = exercise.sets[i + 1];
    const tr = document.createElement("tr");
    if (set.isWarmup) {
      tr.classList.add("warmup-row");
      if (nextSet && !nextSet.isWarmup) {
        tr.classList.add("warmup-end");
      }
    }

    const tdWeight = document.createElement("td");
    tdWeight.textContent = `${set.weight}`;

    const tdReps = document.createElement("td");
    tdReps.textContent = set.notes === "AMRAP" ? `${set.reps}+` : `${set.reps}`;

    tr.append(tdWeight, tdReps);
    tbody.appendChild(tr);
  }

  table.appendChild(tbody);
  return table;
}

function renderTrainingBlock() {
  if (state.lifts.size === 0) {
    blockSection.classList.add("hidden");
    return;
  }

  const homeSessions = generateTrainingBlock(state.lifts, { gym: "home" });
  const workSessions = generateTrainingBlock(state.lifts, { gym: "work" });

  blockSection.classList.remove("hidden");
  blockSessionsContainer.innerHTML = "";

  for (let i = 0; i < homeSessions.length; i++) {
    const homeSession = homeSessions[i];
    const workSession = workSessions[i];

    const card = document.createElement("article");
    card.className = "workout-card";

    const header = document.createElement("div");
    header.className = "workout-card-header";

    const title = document.createElement("h3");
    title.className = "workout-title";
    title.textContent = `Session ${homeSession.sessionNumber} · ${homeSession.workoutLabel}`;

    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = homeSession.phaseLabel;

    header.append(title, badge);

    // Single shared Home | Work column header for the whole session card
    const gymColumnsHeader = document.createElement("div");
    gymColumnsHeader.className = "gym-columns-header";
    gymColumnsHeader.innerHTML = `
      <span class="gym-column-label gym-home">Home</span>
      <span class="gym-column-label gym-work">Work</span>
    `;

    const exercisesWrap = document.createElement("div");
    exercisesWrap.className = "workout-exercises";

    for (let j = 0; j < homeSession.exercises.length; j++) {
      const homeEx = homeSession.exercises[j];
      const workEx = workSession.exercises[j];

      const block = document.createElement("div");
      block.className = "workout-exercise-block";

      if (homeEx.isBodyweight) {
        const bwRow = document.createElement("div");
        bwRow.className = "workout-bodyweight-row";

        const nameEl = document.createElement("span");
        nameEl.className = "workout-item-name";
        nameEl.textContent = homeEx.name;

        const detailEl = document.createElement("span");
        detailEl.className = "workout-item-detail";
        detailEl.textContent = `Bodyweight × ${homeEx.sets[0].reps}`;

        bwRow.append(nameEl, detailEl);
        block.appendChild(bwRow);
      } else {
        const nameEl = document.createElement("div");
        nameEl.className = "workout-item-name";
        nameEl.textContent = homeEx.name;
        block.appendChild(nameEl);

        if (homeEx.missingData) {
          const emptyEl = document.createElement("p");
          emptyEl.className = "workout-item-detail";
          emptyEl.textContent = "Select at least one recent session above";
          block.appendChild(emptyEl);
        } else {
          const pair = document.createElement("div");
          pair.className = "gym-tables-pair";
          pair.append(
            buildSetTable(homeEx, "gym-home"),
            buildSetTable(workEx, "gym-work")
          );
          block.appendChild(pair);
        }
      }

      exercisesWrap.appendChild(block);
    }

    const homeJson = JSON.stringify(homeSession.fitNotesWorkout, null, 2);
    const workJson = JSON.stringify(workSession.fitNotesWorkout, null, 2);

    const actions = document.createElement("div");
    actions.className = "copy-actions";
    actions.append(
      createCopyButton("Copy Home JSON", homeJson),
      createCopyButton("Copy Work JSON", workJson, "copy-button-secondary")
    );

    card.append(header, gymColumnsHeader, exercisesWrap, actions);
    blockSessionsContainer.appendChild(card);
  }
}

csvFileInput.addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  if (!file) {
    return;
  }

  uploadStatus.classList.remove("error");
  uploadStatus.textContent = `Reading ${file.name}…`;

  try {
    const start = performance.now();
    const text = await file.text();
    const records = parseFitNotesCsv(text);
    const exercisesMap = groupByExercise(records);
    buildLiftsFromParsed(exercisesMap);
    const elapsedMs = Math.round(performance.now() - start);

    state.meta = {
      fileName: file.name,
      totalSets: records.length,
      totalExercises: exercisesMap.size,
      importedAt: new Date().toISOString(),
    };

    saveState();

    uploadStatus.textContent = `Loaded ${file.name} (${records.length.toLocaleString()} sets across ${exercisesMap.size} exercises in ${elapsedMs} ms). Saved locally for offline use.`;
    renderRecentSummary();
    renderTrainingBlock();
  } catch (err) {
    uploadStatus.classList.add("error");
    uploadStatus.textContent = err.message || "Could not parse CSV file.";
  }
});

clearDataBtn.addEventListener("click", clearSavedState);

helpOpenBtn.addEventListener("click", () => {
  helpDialog.showModal();
});

helpCloseBtn.addEventListener("click", () => {
  helpDialog.close();
});

helpDialog.addEventListener("click", (event) => {
  if (event.target === helpDialog) {
    helpDialog.close();
  }
});

// Restore saved data on page load if available
if (loadSavedState()) {
  const fileLabel = state.meta?.fileName || "previous import";
  const savedDate = state.meta?.importedAt
    ? formatTimestamp(state.meta.importedAt)
    : "";
  uploadStatus.textContent = savedDate
    ? `Restored ${fileLabel} (saved ${savedDate}).`
    : `Restored ${fileLabel}.`;
  renderRecentSummary();
  renderTrainingBlock();
}

// Register offline Service Worker (works on HTTPS / GitHub Pages and localhost)
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {
      // Non-HTTPS LAN preview skips service worker silently
    });
  });
}
