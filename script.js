import { parseFitNotesCsv, groupByExercise } from "./parser.js";
import {
  inferEquipmentType,
  getRecentBestSessions,
  calculateTrainingMax,
} from "./calculator.js";
import { MAIN_LIFTS, generateTrainingBlock } from "./program.js";

const csvFileInput = document.getElementById("csv-file");
const uploadStatus = document.getElementById("upload-status");
const summarySection = document.getElementById("summary-section");
const summaryExercisesContainer = document.getElementById("summary-exercises");
const blockSection = document.getElementById("block-section");
const blockSessionsContainer = document.getElementById("block-sessions");

const DEFAULT_RECENT_SELECTED = 3;
const RECENT_DISPLAY_LIMIT = 5;

const state = {
  exercises: new Map(),
  // Map<exerciseName, Set<date>>
  selectedDatesByExercise: new Map(),
};

function formatNum(value, decimals = 2) {
  return Number(value).toFixed(decimals);
}

function initDefaultSelections() {
  state.selectedDatesByExercise.clear();

  for (const name of MAIN_LIFTS) {
    const data = state.exercises.get(name);
    if (!data) {
      continue;
    }
    const recent = getRecentBestSessions(data, RECENT_DISPLAY_LIMIT);
    const defaultSelected = new Set(
      recent.slice(0, DEFAULT_RECENT_SELECTED).map((s) => s.date)
    );
    state.selectedDatesByExercise.set(name, defaultSelected);
  }
}

function renderRecentSummary() {
  if (state.exercises.size === 0) {
    summarySection.classList.add("hidden");
    return;
  }

  summarySection.classList.remove("hidden");
  summaryExercisesContainer.innerHTML = "";

  for (const name of MAIN_LIFTS) {
    const data = state.exercises.get(name);
    const card = document.createElement("article");
    card.className = "summary-card";

    const header = document.createElement("div");
    header.className = "summary-card-header";

    const titleGroup = document.createElement("div");
    titleGroup.className = "summary-title-group";

    const title = document.createElement("h3");
    title.textContent = name;
    titleGroup.appendChild(title);

    if (!data) {
      header.appendChild(titleGroup);
      const emptyMsg = document.createElement("p");
      emptyMsg.className = "hint";
      emptyMsg.textContent = "No weighted sessions found in this CSV.";
      card.append(header, emptyMsg);
      summaryExercisesContainer.appendChild(card);
      continue;
    }

    const equipment = inferEquipmentType(data);
    const eqBadge = document.createElement("span");
    eqBadge.className = "badge";
    eqBadge.textContent = equipment === "dumbbell" ? "Dumbbell" : "Barbell";
    titleGroup.appendChild(eqBadge);

    const recentSessions = getRecentBestSessions(data, RECENT_DISPLAY_LIMIT);
    const selectedDates = state.selectedDatesByExercise.get(name) || new Set();
    const trainingMax = calculateTrainingMax(recentSessions, selectedDates);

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

    for (const session of recentSessions) {
      const isSelected = selectedDates.has(session.date);
      const tr = document.createElement("tr");
      if (!isSelected) {
        tr.classList.add("unselected");
      }

      const tdCheck = document.createElement("td");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "session-checkbox";
      checkbox.checked = isSelected;
      checkbox.setAttribute("aria-label", `Use ${name} session on ${session.date}`);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) {
          selectedDates.add(session.date);
        } else {
          selectedDates.delete(session.date);
        }
        renderRecentSummary();
        renderTrainingBlock();
      });
      tdCheck.appendChild(checkbox);

      const tdDate = document.createElement("td");
      tdDate.textContent = session.date;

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

function renderTrainingBlock() {
  if (state.exercises.size === 0) {
    blockSection.classList.add("hidden");
    return;
  }

  const sharedOptions = {
    selectedDatesByExercise: state.selectedDatesByExercise,
  };

  const homeSessions = generateTrainingBlock(state.exercises, {
    ...sharedOptions,
    gym: "home",
  });
  const workSessions = generateTrainingBlock(state.exercises, {
    ...sharedOptions,
    gym: "work",
  });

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

    const list = document.createElement("ul");
    list.className = "workout-list";

    for (let j = 0; j < homeSession.exercises.length; j++) {
      const homeEx = homeSession.exercises[j];
      const workEx = workSession.exercises[j];

      const li = document.createElement("li");
      li.className = "workout-item";

      const nameEl = document.createElement("span");
      nameEl.className = "workout-item-name";
      nameEl.textContent = homeEx.name;

      const detailEl = document.createElement("span");
      detailEl.className = "workout-item-detail";

      if (homeEx.isBodyweight) {
        detailEl.textContent = `Bodyweight × ${homeEx.sets[0].reps}`;
      } else if (homeEx.missingData) {
        detailEl.textContent = "Select at least one recent session above";
      } else {
        detailEl.textContent = `Home: ${homeEx.targetWeight} kg (2×${homeEx.subMaxReps}, 1×${homeEx.amrapTargetReps}+) · Work: ${workEx.targetWeight} kg (2×${workEx.subMaxReps}, 1×${workEx.amrapTargetReps}+)`;
      }

      li.append(nameEl, detailEl);
      list.appendChild(li);
    }

    const homeJson = JSON.stringify(homeSession.fitNotesWorkout, null, 2);
    const workJson = JSON.stringify(workSession.fitNotesWorkout, null, 2);

    const actions = document.createElement("div");
    actions.className = "copy-actions";
    actions.append(
      createCopyButton("Copy Home JSON", homeJson),
      createCopyButton("Copy Work JSON", workJson, "copy-button-secondary")
    );

    card.append(header, list, actions);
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
    state.exercises = groupByExercise(records);
    initDefaultSelections();
    const elapsedMs = Math.round(performance.now() - start);

    uploadStatus.textContent = `Loaded ${file.name} (${records.length.toLocaleString()} sets across ${state.exercises.size} exercises in ${elapsedMs} ms).`;
    renderRecentSummary();
    renderTrainingBlock();
  } catch (err) {
    uploadStatus.classList.add("error");
    uploadStatus.textContent = err.message || "Could not parse CSV file.";
    summarySection.classList.add("hidden");
    blockSection.classList.add("hidden");
  }
});
