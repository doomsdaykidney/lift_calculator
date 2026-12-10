import { parseFitNotesCsv, groupByExercise } from "./parser.js?v=3";
import {
  inferEquipmentType,
  getRecentBestSessions,
  getRecentHistoryWindow,
  calculateTrainingMax,
} from "./calculator.js?v=44";
import {
  MAIN_LIFTS,
  ALL_TRACKED_LIFTS,
  getLiftDisplayName,
  generateTrainingBlock,
} from "./program.js?v=59";

const csvFileInput = document.getElementById("csv-file");
const uploadStatus = document.getElementById("upload-status");
const clearDataBtn = document.getElementById("clear-data-btn");
const quickCopySection = document.getElementById("quick-copy-section");
const quickCopyGrid = document.getElementById("quick-copy-grid");
const summarySection = document.getElementById("summary-section");
const summaryExercisesContainer = document.getElementById("summary-exercises");
const blockSection = document.getElementById("block-section");
const blockSessionsContainer = document.getElementById("block-sessions");
const helpOpenBtn = document.getElementById("help-open-btn");
const helpCloseBtn = document.getElementById("help-close-btn");
const helpDialog = document.getElementById("help-dialog");
const optionsOpenBtn = document.getElementById("options-open-btn");
const optionsCloseBtn = document.getElementById("options-close-btn");
const optionsDialog = document.getElementById("options-dialog");
const optionStartWith = document.getElementById("option-start-with");
const optionWorkingRpe = document.getElementById("option-working-rpe");
const optionMatchFinalReps = document.getElementById("option-match-final-reps");
const optionShowGraphs = document.getElementById("option-show-graphs");
const optionIncludeRows = document.getElementById("option-include-rows");
const optionQuickCopy = document.getElementById("option-quick-copy");

const STORAGE_KEY = "lift_calculator_state_v1";
const OPTIONS_STORAGE_KEY = "lift_calculator_options_v1";
const DEFAULT_RECENT_SELECTED = 3;
const RECENT_DISPLAY_LIMIT = 5;
const CHART_WINDOW_DAYS = 90;
const VALID_WORKING_RPES = [6, 7, 8, 9];

const state = {
  // Map<exerciseName, { equipment, recentSessions, historySessions, selectedDates: Set<string> }>
  lifts: new Map(),
  meta: null,
  options: {
    startWith: "bench", // "bench" | "ohp"
    workingRpe: 8,
    matchFinalSetReps: false,
    showGraphs: false,
    includeRows: false,
    quickCopy: false,
  },
};

let activeChartDismiss = null;

function dismissActiveChartTooltip() {
  if (activeChartDismiss) {
    const fn = activeChartDismiss;
    activeChartDismiss = null;
    fn();
  }
}

window.addEventListener("scroll", dismissActiveChartTooltip, { passive: true });
document.addEventListener("click", dismissActiveChartTooltip);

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

function syncSegmentedControl(container, activeValue) {
  const target = String(activeValue);
  for (const btn of container.querySelectorAll(".segmented-btn")) {
    btn.setAttribute("aria-pressed", btn.dataset.value === target ? "true" : "false");
  }
}

function bindSegmentedControl(container, onSelect) {
  container.addEventListener("click", (event) => {
    const btn = event.target.closest(".segmented-btn");
    if (!btn || !container.contains(btn)) {
      return;
    }
    onSelect(btn.dataset.value);
  });
}

function saveOptions() {
  try {
    localStorage.setItem(OPTIONS_STORAGE_KEY, JSON.stringify(state.options));
  } catch {
    // Ignore storage errors
  }
}

function loadSavedOptions() {
  try {
    const raw = localStorage.getItem(OPTIONS_STORAGE_KEY);
    if (!raw) {
      return;
    }
    const parsed = JSON.parse(raw);
    if (parsed && (parsed.startWith === "bench" || parsed.startWith === "ohp")) {
      state.options.startWith = parsed.startWith;
    }
    if (parsed && VALID_WORKING_RPES.includes(Number(parsed.workingRpe))) {
      state.options.workingRpe = Number(parsed.workingRpe);
    }
    if (parsed && typeof parsed.matchFinalSetReps === "boolean") {
      state.options.matchFinalSetReps = parsed.matchFinalSetReps;
    }
    if (parsed && typeof parsed.showGraphs === "boolean") {
      state.options.showGraphs = parsed.showGraphs;
    }
    if (parsed && typeof parsed.includeRows === "boolean") {
      state.options.includeRows = parsed.includeRows;
    }
    if (parsed && typeof parsed.quickCopy === "boolean") {
      state.options.quickCopy = parsed.quickCopy;
    }
  } catch {
    // Ignore storage errors
  }
  syncSegmentedControl(optionStartWith, state.options.startWith);
  syncSegmentedControl(optionWorkingRpe, state.options.workingRpe);
  optionMatchFinalReps.checked = state.options.matchFinalSetReps;
  optionShowGraphs.checked = state.options.showGraphs;
  optionIncludeRows.checked = state.options.includeRows;
  optionQuickCopy.checked = state.options.quickCopy;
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
        historySessions: (lift.historySessions || []).map((s) => ({
          date: s.date,
          weightKg: s.weightKg ?? null,
          reps: s.reps ?? null,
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
      const recentSessions = Array.isArray(lift.recentSessions) ? lift.recentSessions : [];
      const historySessions = Array.isArray(lift.historySessions)
        ? lift.historySessions
        : recentSessions
            .map((s) => ({
              date: s.date,
              weightKg: s.bestSet?.weightKg ?? null,
              reps: s.bestSet?.reps ?? null,
              estimated1RM: s.estimated1RM,
            }))
            .reverse();

      state.lifts.set(name, {
        equipment: lift.equipment === "dumbbell" ? "dumbbell" : "barbell",
        recentSessions,
        historySessions,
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
  quickCopySection.classList.add("hidden");
  summarySection.classList.add("hidden");
  blockSection.classList.add("hidden");
}

function buildLiftsFromParsed(exercisesMap) {
  state.lifts.clear();

  // Anchor the 3-month chart window to the latest workout date in the CSV
  let latestCsvDate = "";
  for (const data of exercisesMap.values()) {
    if (data.latestDate && data.latestDate > latestCsvDate) {
      latestCsvDate = data.latestDate;
    }
  }

  for (const name of ALL_TRACKED_LIFTS) {
    const data = exercisesMap.get(name);
    if (!data) {
      continue;
    }
    const recentSessions = getRecentBestSessions(data, RECENT_DISPLAY_LIMIT);
    const historySessions = getRecentHistoryWindow(
      data,
      CHART_WINDOW_DAYS,
      latestCsvDate || null
    );
    const selectedDates = new Set(
      recentSessions.slice(0, DEFAULT_RECENT_SELECTED).map((s) => s.date)
    );
    state.lifts.set(name, {
      equipment: inferEquipmentType(data),
      recentSessions,
      historySessions,
      selectedDates,
    });
  }
}

function median(nums) {
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

/**
 * Compute a 5-point moving average trend line that ignores local anomalies
 * (points deviating by >12% from the median of adjacent sessions).
 * Uses any lead-in points older than the 3-month window to warm up the
 * moving average, then filters visible points/trend to the 3-month window.
 */
function computeTrendLine(points) {
  const ANOMALY_THRESHOLD = 0.12;
  const WINDOW_SIZE = 5;

  const allTimes = points.map((p) => Date.parse(`${p.date}T00:00:00Z`));
  const maxTime = allTimes.length > 0 ? Math.max(...allTimes) : 0;
  const windowStartMs = maxTime - CHART_WINDOW_DAYS * 86400000;

  const annotatedAll = points.map((p, i) => {
    const neighbors = [];
    for (let offset = -2; offset <= 2; offset++) {
      if (offset === 0) continue;
      const idx = i + offset;
      if (idx >= 0 && idx < points.length) {
        neighbors.push(points[idx].estimated1RM);
      }
    }

    let isAnomaly = false;
    if (neighbors.length >= 2) {
      const med = median(neighbors);
      if (med > 0 && Math.abs(p.estimated1RM - med) / med > ANOMALY_THRESHOLD) {
        isAnomaly = true;
      }
    }

    return { ...p, timeMs: allTimes[i], isAnomaly };
  });

  const clean = annotatedAll.filter((p) => !p.isAnomaly);
  const allTrendPoints = [];

  // Only emit true 5-point moving average values once 5 clean points exist
  // (fall back to partial window only if the entire history has fewer than 5 clean points)
  const minWindow = Math.min(WINDOW_SIZE, clean.length);
  for (let i = minWindow - 1; i < clean.length; i++) {
    const start = Math.max(0, i - WINDOW_SIZE + 1);
    let sum = 0;
    for (let j = start; j <= i; j++) {
      sum += clean[j].estimated1RM;
    }
    allTrendPoints.push({
      date: clean[i].date,
      timeMs: clean[i].timeMs,
      value: sum / (i - start + 1),
    });
  }

  // Restrict visible dots & trend line to the 3-month window
  const annotated = annotatedAll.filter((p) => p.timeMs >= windowStartMs);
  const visibleTrendPoints = allTrendPoints.filter((tp) => tp.timeMs >= windowStartMs);

  // If we have a trend point just before the 3-month cutoff, interpolate the value at the
  // left Y-axis edge so the trend line enters smoothly from the axis rather than starting at the first dot
  const trendPoints = [...visibleTrendPoints];
  const lastBeforeWindow = [...allTrendPoints].reverse().find((tp) => tp.timeMs < windowStartMs);
  if (lastBeforeWindow && visibleTrendPoints.length > 0 && visibleTrendPoints[0].timeMs > windowStartMs) {
    const firstInWindow = visibleTrendPoints[0];
    const t = (windowStartMs - lastBeforeWindow.timeMs) / (firstInWindow.timeMs - lastBeforeWindow.timeMs);
    const interpolatedVal = lastBeforeWindow.value + t * (firstInWindow.value - lastBeforeWindow.value);
    trendPoints.unshift({
      date: new Date(windowStartMs).toISOString().slice(0, 10),
      timeMs: windowStartMs,
      value: interpolatedVal,
    });
  }

  let direction = "neutral";
  let deltaKg = 0;

  if (allTrendPoints.length >= 2) {
    const latest = allTrendPoints[allTrendPoints.length - 1].value;
    const compareIdx = Math.max(0, allTrendPoints.length - 4);
    const earlier = allTrendPoints[compareIdx].value;
    deltaKg = latest - earlier;
    const pctChange = earlier > 0 ? deltaKg / earlier : 0;

    if (pctChange > 0.01) {
      direction = "up";
    } else if (pctChange < -0.01) {
      direction = "down";
    }
  }

  return { annotated, trendPoints, direction, deltaKg, minTime: windowStartMs, maxTime };
}

function createTrendBadge(direction) {
  const trendBadge = document.createElement("span");
  trendBadge.className = `trend-badge trend-${direction}`;
  if (direction === "up") {
    trendBadge.textContent = "↗ Getting swole lad";
  } else if (direction === "down") {
    trendBadge.textContent = "↘ Put in the work";
  } else {
    trendBadge.textContent = "→ Holding steady";
  }
  return trendBadge;
}

/**
 * Build a lightweight inline SVG scatter + 5-point moving average trend chart
 * over the 3-month history window, with a labeled dashed TM line and
 * date-positioned outlier markers along the top/bottom edges.
 */
function buildProgressChart(points, selectedDates, trainingMax, trendData) {
  const wrap = document.createElement("div");
  wrap.className = "lift-chart-wrap";

  if (!points || points.length === 0) {
    const empty = document.createElement("p");
    empty.className = "hint";
    empty.textContent = "No lifts in the last 3 months.";
    wrap.appendChild(empty);
    return wrap;
  }

  const { annotated, trendPoints, direction, minTime, maxTime } =
    trendData || computeTrendLine(points);

  if (annotated.length === 0) {
    const empty = document.createElement("p");
    empty.className = "hint";
    empty.textContent = "No lifts in the last 3 months.";
    wrap.appendChild(empty);
    return wrap;
  }

  const W = 320;
  const H = 180;
  const padL = 24;
  const padR = 8;
  const padT = 10;
  const padB = 20;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const times = annotated.map((p) => p.timeMs);
  const timeSpan = Math.max(86400000, maxTime - minTime);

  // Scale Y-axis strictly from non-anomalous points (+ TM) so outliers never squash the chart
  const nonAnomalous = annotated.filter((p) => !p.isAnomaly);
  const scaleValues = (nonAnomalous.length > 0 ? nonAnomalous : annotated).map(
    (p) => p.estimated1RM
  );
  if (trainingMax !== null) {
    scaleValues.push(trainingMax);
  }

  const rawMin = Math.min(...scaleValues);
  const rawMax = Math.max(...scaleValues);

  // Snap upper and lower bounds tightly to 5 kg increments
  const boundStep = 5;
  let yMin = Math.floor((rawMin - 1) / boundStep) * boundStep;
  let yMax = Math.ceil((rawMax + 1) / boundStep) * boundStep;

  if (yMax - yMin < boundStep * 2) {
    yMin -= boundStep;
    yMax += boundStep;
  }

  const ySpan = Math.max(boundStep, yMax - yMin);

  // Uniformly spaced round Y-axis labels (every 5 kg for compact spans, 10/20 kg for wider spans)
  const labelStep = ySpan <= 25 ? 5 : ySpan <= 50 ? 10 : 20;
  const yTicks = [];
  const firstLabel = Math.ceil(yMin / labelStep) * labelStep;
  for (let v = firstLabel; v <= yMax; v += labelStep) {
    yTicks.push(v);
  }

  const xFor = (ms) => padL + ((ms - minTime) / timeSpan) * plotW;
  const yFor = (val) => padT + plotH - ((val - yMin) / ySpan) * plotH;

  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("class", "lift-chart");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Last 3 months estimated 1RM progress chart");

  const addEl = (tag, attrs = {}, text = null) => {
    const el = document.createElementNS(svgNS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v));
    }
    if (text !== null) {
      el.textContent = text;
    }
    svg.appendChild(el);
    return el;
  };

  // Subtle Y-axis spine
  addEl("line", { x1: padL, y1: padT, x2: padL, y2: padT + plotH, class: "chart-axis" });

  // Vertical month-divider gridlines at 1/3 and 2/3 across the 3-month window
  for (const frac of [1 / 3, 2 / 3]) {
    const x = padL + plotW * frac;
    addEl("line", {
      x1: x.toFixed(1),
      y1: padT,
      x2: x.toFixed(1),
      y2: padT + plotH,
      class: "chart-grid-minor",
    });
  }

  // Horizontal gridlines every 5 kg; label only the non-crowded yTicks
  const labeledTicks = new Set(yTicks);
  for (let val = yMin; val <= yMax; val += 5) {
    const y = yFor(val);
    const isLabeled = labeledTicks.has(val);
    addEl("line", {
      x1: padL,
      y1: y,
      x2: W - padR,
      y2: y,
      class: isLabeled ? "chart-grid" : "chart-grid-minor",
    });
    if (isLabeled) {
      addEl(
        "text",
        { x: padL - 4, y: y + 3, "text-anchor": "end", class: "chart-label" },
        `${Math.round(val)}`
      );
    }
  }

  // Clean X-axis label without individual dates
  addEl(
    "text",
    { x: padL + plotW / 2, y: H - 5, "text-anchor": "middle", class: "chart-label" },
    "Last 3 months"
  );

  // Subtle unlabelled Training Max indicator on the right-hand edge
  if (trainingMax !== null) {
    const yTm = yFor(trainingMax);
    const rightEdge = W - padR;
    const marker = addEl("polygon", {
      points: `${rightEdge + 1},${yTm.toFixed(1)} ${rightEdge + 6},${(yTm - 3.2).toFixed(1)} ${rightEdge + 6},${(yTm + 3.2).toFixed(1)}`,
      class: "chart-tm-marker",
    });
    const title = document.createElementNS(svgNS, "title");
    title.textContent = `Training Max: ${formatNum(trainingMax, 2)} kg`;
    marker.appendChild(title);
  }

  // 5-point anomaly-filtered moving average trend line
  if (trendPoints.length > 1) {
    const polyPoints = trendPoints
      .map((tp) => {
        const ms = Date.parse(`${tp.date}T00:00:00Z`);
        return `${xFor(ms).toFixed(1)},${yFor(tp.value).toFixed(1)}`;
      })
      .join(" ");
    addEl("polyline", {
      points: polyPoints,
      class: `chart-trend-line trend-${direction}`,
    });
  }

  // Individual session scatter points; omit off-scale anomalies and mark their X position
  const base = padT + plotH;
  const interactivePoints = [];

  for (let i = 0; i < annotated.length; i++) {
    const p = annotated[i];
    const x = xFor(times[i]);

    if (p.isAnomaly && p.estimated1RM > yMax) {
      const yMarker = padT - 5;
      const tri = addEl("polygon", {
        points: `${x.toFixed(1)},${padT - 8} ${(x - 3).toFixed(1)},${padT - 2} ${(x + 3).toFixed(1)},${padT - 2}`,
        class: "chart-outlier-marker",
      });
      const title = document.createElementNS(svgNS, "title");
      title.textContent = `${formatDate(p.date)}: ${formatNum(p.estimated1RM, 2)} kg (omitted high outlier)`;
      tri.appendChild(title);
      interactivePoints.push({ x, y: yMarker, point: p, omitted: "high" });
      continue;
    }

    if (p.isAnomaly && p.estimated1RM < yMin) {
      const yMarker = base + 5;
      const tri = addEl("polygon", {
        points: `${x.toFixed(1)},${base + 7} ${(x - 3).toFixed(1)},${base + 2} ${(x + 3).toFixed(1)},${base + 2}`,
        class: "chart-outlier-marker",
      });
      const title = document.createElementNS(svgNS, "title");
      title.textContent = `${formatDate(p.date)}: ${formatNum(p.estimated1RM, 2)} kg (omitted low outlier)`;
      tri.appendChild(title);
      interactivePoints.push({ x, y: yMarker, point: p, omitted: "low" });
      continue;
    }

    const y = yFor(p.estimated1RM);
    const isSel = selectedDates.has(p.date);
    let dotClass = "chart-dot";
    if (isSel) {
      dotClass += " selected";
    } else if (p.isAnomaly) {
      dotClass += " anomaly";
    }

    const circle = addEl("circle", {
      cx: x.toFixed(1),
      cy: y.toFixed(1),
      r: isSel ? 3.5 : p.isAnomaly ? 2.2 : 2.6,
      class: dotClass,
    });
    const title = document.createElementNS(svgNS, "title");
    const suffix = p.isAnomaly ? " (ignored outlier)" : "";
    title.textContent = `${formatDate(p.date)}: ${formatNum(p.estimated1RM, 2)} kg${suffix}`;
    circle.appendChild(title);
    interactivePoints.push({ x, y, point: p, omitted: null });
  }

  // Highlight ring for the tapped/active point
  const activeRing = addEl("circle", {
    cx: 0,
    cy: 0,
    r: 6.5,
    class: "chart-active-ring hidden",
  });

  // Floating popover tooltip (positioned absolutely so it never shifts page layout)
  const tooltip = document.createElement("div");
  tooltip.className = "chart-tooltip hidden";

  let activeDate = null;

  const hideTooltip = () => {
    activeDate = null;
    activeRing.classList.add("hidden");
    tooltip.classList.add("hidden");
  };

  svg.addEventListener("click", (event) => {
    event.stopPropagation();

    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      return;
    }
    const clickX = ((event.clientX - rect.left) / rect.width) * W;
    const clickY = ((event.clientY - rect.top) / rect.height) * H;

    // Generous thumb hit radius (22 SVG units)
    const maxDistSq = 22 * 22;
    let nearest = null;
    let bestDistSq = maxDistSq;

    for (const item of interactivePoints) {
      const dx = item.x - clickX;
      const dy = item.y - clickY;
      const distSq = dx * dx + dy * dy;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        nearest = item;
      }
    }

    if (!nearest || nearest.point.date === activeDate) {
      dismissActiveChartTooltip();
      hideTooltip();
      return;
    }

    // Dismiss any tooltip open on another chart first
    if (activeChartDismiss && activeChartDismiss !== hideTooltip) {
      dismissActiveChartTooltip();
    }
    activeChartDismiss = hideTooltip;

    activeDate = nearest.point.date;
    activeRing.setAttribute("cx", nearest.x.toFixed(1));
    activeRing.setAttribute("cy", nearest.y.toFixed(1));
    activeRing.classList.remove("hidden");

    const p = nearest.point;
    const parts = [formatDate(p.date)];
    if (p.weightKg !== null && p.weightKg !== undefined && p.reps) {
      parts.push(`${p.weightKg} kg × ${p.reps}`);
    }
    parts.push(`1RM ${formatNum(p.estimated1RM, 1)} kg`);
    if (p.isAnomaly) {
      parts.push("outlier");
    }

    tooltip.textContent = parts.join(" · ");
    tooltip.classList.remove("hidden");

    // Position floating tooltip above (or below if near top) and clamp horizontally inside wrap
    const wrapRect = wrap.getBoundingClientRect();
    const ptX = (nearest.x / W) * rect.width + (rect.left - wrapRect.left);
    const ptY = (nearest.y / H) * rect.height + (rect.top - wrapRect.top);
    const tipW = tooltip.offsetWidth;
    const tipH = tooltip.offsetHeight;

    const clampedLeft = Math.max(6, Math.min(wrapRect.width - tipW - 6, ptX - tipW / 2));
    const showBelow = ptY - tipH - 12 < 4;
    const topPos = showBelow ? ptY + 12 : ptY - tipH - 12;

    tooltip.style.left = `${Math.round(clampedLeft)}px`;
    tooltip.style.top = `${Math.round(topPos)}px`;
  });

  wrap.append(svg, tooltip);
  return wrap;
}

function renderRecentSummary() {
  if (state.lifts.size === 0) {
    summarySection.classList.add("hidden");
    return;
  }

  summarySection.classList.remove("hidden");
  clearDataBtn.classList.remove("hidden");
  summaryExercisesContainer.innerHTML = "";

  const activeLifts = state.options.includeRows ? ALL_TRACKED_LIFTS : MAIN_LIFTS;

  for (const name of activeLifts) {
    const lift = state.lifts.get(name);
    const card = document.createElement("article");
    card.className = "summary-card";

    const header = document.createElement("div");
    header.className = "summary-card-header";

    const titleGroup = document.createElement("div");
    titleGroup.className = "summary-title-group";

    const title = document.createElement("h3");
    title.textContent = getLiftDisplayName(name);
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

    const headerTop = document.createElement("div");
    headerTop.className = "summary-header-top";
    headerTop.appendChild(titleGroup);

    const trendData =
      lift.historySessions && lift.historySessions.length > 0
        ? computeTrendLine(lift.historySessions)
        : null;

    if (trendData) {
      headerTop.appendChild(createTrendBadge(trendData.direction));
    }

    const trainingMax = calculateTrainingMax(lift.recentSessions, lift.selectedDates);

    const tmEl = document.createElement("span");
    tmEl.className = "summary-tm";
    tmEl.textContent =
      trainingMax === null ? "TM: —" : `TM: ${formatNum(trainingMax, 2)} kg`;

    header.append(headerTop, tmEl);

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

    if (state.options.showGraphs) {
      const chart = buildProgressChart(
        lift.historySessions,
        lift.selectedDates,
        trainingMax,
        trendData
      );
      card.append(header, chart, tableWrap);
    } else {
      card.append(header, tableWrap);
    }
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
    tdReps.textContent = set.rpe === 10 || set.notes === "AMRAP" ? `${set.reps}+` : `${set.reps}`;

    tr.append(tdWeight, tdReps);
    tbody.appendChild(tr);
  }

  table.appendChild(tbody);
  return table;
}

function createQuickCopyButton(titleText, gymLabel, jsonString, extraClass = "") {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = extraClass
    ? `copy-button quick-copy-btn ${extraClass}`
    : "copy-button quick-copy-btn";

  const renderContent = (main, sub) => {
    btn.innerHTML = "";
    const titleEl = document.createElement("span");
    titleEl.className = "quick-copy-title";
    titleEl.textContent = main;
    const subEl = document.createElement("span");
    subEl.className = "quick-copy-sub";
    subEl.textContent = sub;
    btn.append(titleEl, subEl);
  };

  renderContent(titleText, gymLabel);

  btn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(jsonString);
      renderContent("Copied!", `${titleText} (${gymLabel})`);
      btn.classList.add("copied");
      setTimeout(() => {
        renderContent(titleText, gymLabel);
        btn.classList.remove("copied");
      }, 2000);
    } catch {
      renderContent("Clipboard blocked", gymLabel);
    }
  });
  return btn;
}

function renderTrainingBlock() {
  if (state.lifts.size === 0) {
    quickCopySection.classList.add("hidden");
    blockSection.classList.add("hidden");
    return;
  }

  const blockOptions = {
    includeRows: state.options.includeRows,
    startWith: state.options.startWith,
    workingRpe: state.options.workingRpe,
    matchFinalSetReps: state.options.matchFinalSetReps,
  };
  const homeSessions = generateTrainingBlock(state.lifts, { ...blockOptions, gym: "home" });
  const workSessions = generateTrainingBlock(state.lifts, { ...blockOptions, gym: "work" });

  // Render optional Quick Copy section above Recent Summary
  if (state.options.quickCopy) {
    quickCopySection.classList.remove("hidden");
    quickCopyGrid.innerHTML = "";
    for (let i = 0; i < homeSessions.length; i++) {
      const homeSession = homeSessions[i];
      const workSession = workSessions[i];
      const dayShort = homeSession.workoutId === "bench" ? "Bench" : "OHP";
      const label = `${dayShort} · ${homeSession.phaseLabel}`;
      const homeJson = JSON.stringify(homeSession.fitNotesWorkout, null, 2);
      const workJson = JSON.stringify(workSession.fitNotesWorkout, null, 2);
      quickCopyGrid.append(
        createQuickCopyButton(label, "Home", homeJson),
        createQuickCopyButton(label, "Work", workJson, "copy-button-secondary")
      );
    }
  } else {
    quickCopySection.classList.add("hidden");
  }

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
    title.textContent = homeSession.title;

    header.append(title);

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
        nameEl.textContent = homeEx.displayName || getLiftDisplayName(homeEx.name);

        const detailEl = document.createElement("span");
        detailEl.className = "workout-item-detail";
        detailEl.textContent = `Bodyweight × ${homeEx.sets[0].reps}`;

        bwRow.append(nameEl, detailEl);
        block.appendChild(bwRow);
      } else {
        const nameEl = document.createElement("div");
        nameEl.className = "workout-item-name";
        nameEl.textContent = homeEx.displayName || getLiftDisplayName(homeEx.name);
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
      createCopyButton("Copy Home", homeJson),
      createCopyButton("Copy Work", workJson, "copy-button-secondary")
    );

    card.append(header, exercisesWrap, actions);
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
    const text = await file.text();
    const records = parseFitNotesCsv(text);
    const exercisesMap = groupByExercise(records);
    buildLiftsFromParsed(exercisesMap);

    state.meta = {
      fileName: file.name,
      totalSets: records.length,
      totalExercises: exercisesMap.size,
      importedAt: new Date().toISOString(),
    };

    saveState();

    uploadStatus.textContent = `Loaded ${file.name} — saved locally for offline use.`;
    renderRecentSummary();
    renderTrainingBlock();
  } catch (err) {
    uploadStatus.classList.add("error");
    uploadStatus.textContent = err.message || "Could not parse CSV file.";
  }
});

clearDataBtn.addEventListener("click", clearSavedState);

function bindDialog(dialog, openBtn, closeBtn) {
  openBtn.addEventListener("click", () => {
    dialog.showModal();
  });

  closeBtn.addEventListener("click", () => {
    dialog.close();
  });

  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) {
      dialog.close();
    }
  });
}

bindDialog(helpDialog, helpOpenBtn, helpCloseBtn);
bindDialog(optionsDialog, optionsOpenBtn, optionsCloseBtn);

bindSegmentedControl(optionStartWith, (value) => {
  state.options.startWith = value === "ohp" ? "ohp" : "bench";
  syncSegmentedControl(optionStartWith, state.options.startWith);
  saveOptions();
  renderTrainingBlock();
});

bindSegmentedControl(optionWorkingRpe, (value) => {
  const rpe = Number(value);
  state.options.workingRpe = VALID_WORKING_RPES.includes(rpe) ? rpe : 8;
  syncSegmentedControl(optionWorkingRpe, state.options.workingRpe);
  saveOptions();
  renderTrainingBlock();
});

optionMatchFinalReps.addEventListener("change", () => {
  state.options.matchFinalSetReps = optionMatchFinalReps.checked;
  saveOptions();
  renderTrainingBlock();
});

optionShowGraphs.addEventListener("change", () => {
  state.options.showGraphs = optionShowGraphs.checked;
  saveOptions();
  renderRecentSummary();
});

optionIncludeRows.addEventListener("change", () => {
  state.options.includeRows = optionIncludeRows.checked;
  saveOptions();
  renderRecentSummary();
  renderTrainingBlock();
});

optionQuickCopy.addEventListener("change", () => {
  state.options.quickCopy = optionQuickCopy.checked;
  saveOptions();
  renderTrainingBlock();
});

loadSavedOptions();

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
