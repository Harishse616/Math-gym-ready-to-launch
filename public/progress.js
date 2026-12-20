"use strict";

const SVG_NS = "http://www.w3.org/2000/svg";
const OPERATIONS = [
  { key: "add", label: "Addition", color: "#f27c68" },
  { key: "subtract", label: "Subtraction", color: "#f1b84b" },
  { key: "multiply", label: "Multiplication", color: "#7bbd9a" },
  { key: "divide", label: "Division", color: "#8f85d5" },
];

function showEmpty(container, message) {
  const empty = document.createElement("p");
  empty.className = "chart-empty";
  empty.textContent = message;
  container.replaceChildren(empty);
}

function svgElement(name, attributes = {}) {
  const element = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  return element;
}

function renderLineChart(container, points, { valueKey, maxValue, formatValue, label, emptyMessage }) {
  if (points.length === 0) {
    showEmpty(container, emptyMessage);
    return;
  }

  const visiblePoints = points.slice(-7);
  const width = 560;
  const height = 220;
  const chart = svgElement("svg", {
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": label,
    class: "progress-chart",
  });
  const left = 44;
  const right = width - 18;
  const top = 14;
  const bottom = height - 34;
  const chartHeight = bottom - top;
  const chartWidth = right - left;

  for (let tick = 0; tick <= 2; tick += 1) {
    const value = (maxValue * tick) / 2;
    const y = bottom - (chartHeight * tick) / 2;
    chart.append(svgElement("line", { x1: left, y1: y, x2: right, y2: y, class: "chart-gridline" }));
    const tickLabel = svgElement("text", { x: left - 8, y: y + 4, "text-anchor": "end", class: "chart-axis-label" });
    tickLabel.textContent = formatValue(value);
    chart.append(tickLabel);
  }

  const coords = visiblePoints.map((point, index) => {
    const x = visiblePoints.length === 1
      ? left + chartWidth / 2
      : left + (chartWidth * index) / (visiblePoints.length - 1);
    const value = Math.max(0, Math.min(maxValue, point[valueKey]));
    const y = bottom - (chartHeight * value) / maxValue;
    return { point, x, y };
  });

  chart.append(svgElement("polyline", {
    points: coords.map(({ x, y }) => `${x},${y}`).join(" "),
    class: "chart-line",
  }));

  for (const { point, x, y } of coords) {
    chart.append(svgElement("circle", { cx: x, cy: y, r: 4, class: "chart-dot" }));
    const dateLabel = svgElement("text", { x, y: height - 9, "text-anchor": "middle", class: "chart-axis-label" });
    dateLabel.textContent = point.label;
    chart.append(dateLabel);
  }

  container.replaceChildren(chart);
}

function operationStatsFromTotals(operationTotals) {
  return Object.fromEntries(OPERATIONS.map(({ key }) => [key, {
    attempted: operationTotals[`${key}_attempted`],
    correct: operationTotals[`${key}_correct`],
  }]));
}

function renderOperations(container, operationTotals) {
  const totals = operationStatsFromTotals(operationTotals);
  const totalAttempts = Object.values(totals).reduce((sum, item) => sum + item.attempted, 0);
  if (totalAttempts === 0) {
    showEmpty(container, "Complete a new Math Gym round to compare operations.");
    return;
  }

  const strongest = OPERATIONS
    .filter(({ key }) => totals[key].attempted > 0)
    .sort((left, right) =>
      (totals[right.key].correct / totals[right.key].attempted) -
      (totals[left.key].correct / totals[left.key].attempted))[0];
  const report = document.createElement("div");
  report.className = "operation-list";

  for (const operation of OPERATIONS) {
    const result = totals[operation.key];
    const row = document.createElement("div");
    row.className = "operation-row";
    const title = document.createElement("div");
    title.className = "operation-title";
    const name = document.createElement("span");
    name.textContent = operation.label;
    const count = document.createElement("span");
    count.textContent = result.attempted === 0
      ? "No attempts"
      : `${result.correct}/${result.attempted} · ${Math.round((result.correct / result.attempted) * 100)}%`;
    title.append(name, count);
    const track = document.createElement("div");
    track.className = "operation-track";
    track.setAttribute("role", "progressbar");
    track.setAttribute("aria-label", `${operation.label} accuracy`);
    track.setAttribute("aria-valuemin", "0");
    track.setAttribute("aria-valuemax", "100");
    const fill = document.createElement("span");
    fill.className = "operation-fill";
    fill.style.width = `${result.attempted ? (result.correct / result.attempted) * 100 : 0}%`;
    fill.style.backgroundColor = operation.color;
    track.setAttribute("aria-valuenow", String(result.attempted
      ? Math.round((result.correct / result.attempted) * 100)
      : 0));
    track.append(fill);
    row.append(title, track);
    report.append(row);
  }

  const strongestLabel = document.createElement("p");
  strongestLabel.className = "strongest-note";
  strongestLabel.textContent = `Strongest so far: ${strongest.label}`;
  report.append(strongestLabel);
  container.replaceChildren(report);
}

function shortDate(value) {
  return new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

window.quickSumReady.then(async ({ user, blocked }) => {
  if (blocked || !user) return;
  const status = document.getElementById("global-status");
  document.getElementById("student-name").textContent = user.name;
  document.getElementById("nav-student-name").textContent = user.name;
  document.getElementById("user-avatar").textContent = user.name.trim().charAt(0).toUpperCase() || "S";
  document.getElementById("nav-grade").textContent = `Grade ${user.grade}`;
  document.getElementById("grade-badge").textContent = `Grade ${user.grade}`;

  try {
    const { totals, history, operationTotals } = await window.quickSumApi("/api/progress");
    const accuracy = totals.attempted === 0 ? 0 : Math.round((totals.correct / totals.attempted) * 100);
    const roundLabel = totals.rounds === 1 ? "round" : "rounds";
    const accuracyRing = document.getElementById("accuracy-ring");
    accuracyRing.style.setProperty("--accuracy", `${accuracy}%`);
    accuracyRing.setAttribute("aria-label", `Overall accuracy ${accuracy}%`);
    document.getElementById("overall-accuracy").textContent = `${accuracy}%`;
    document.getElementById("total-questions").textContent = String(totals.attempted);
    document.getElementById("round-count-note").textContent = `${totals.rounds} ${roundLabel}`;
    document.getElementById("total-rounds").textContent = String(totals.rounds);
    document.getElementById("best-score").textContent = String(totals.best_score);
    document.getElementById("average-accuracy").textContent = `${accuracy}%`;
    document.getElementById("best-streak").textContent = String(totals.best_streak);

    const accuracyMessage = document.getElementById("accuracy-message");
    accuracyMessage.textContent = totals.rounds === 0
      ? "Every expert started here! Complete a round to get started."
      : `${totals.correct} right out of ${totals.attempted} questions. Keep going!`;

    document.getElementById("strongest-operation").textContent = renderStrongestOperation(operationTotals);
    renderOperations(document.getElementById("operation-report"), operationTotals);

    const chronological = [...history].reverse();
    const speedPoints = chronological
      .filter((round) => round.duration_seconds > 0 && round.attempted > 0)
      .map((round) => ({
        label: shortDate(round.completed_at),
        speed: Math.round((round.attempted * 60) / round.duration_seconds),
      }));
    renderLineChart(document.getElementById("speed-chart"), speedPoints, {
      valueKey: "speed",
      maxValue: Math.max(5, Math.ceil(Math.max(0, ...speedPoints.map((point) => point.speed)) / 5) * 5),
      formatValue: (value) => String(Math.round(value)),
      label: "Questions per minute by challenge date",
      emptyMessage: "Your questions-per-minute speed will appear here after a round.",
    });

    const accuracyPoints = chronological
      .filter((round) => round.attempted > 0)
      .map((round) => ({
        label: shortDate(round.completed_at),
        accuracy: Math.round((round.score / round.attempted) * 100),
      }));
    renderLineChart(document.getElementById("performance-chart"), accuracyPoints, {
      valueKey: "accuracy",
      maxValue: 100,
      formatValue: (value) => `${Math.round(value)}%`,
      label: "Accuracy across recent rounds",
      emptyMessage: "Complete a round to start tracking your overall performance.",
    });
  } catch (error) {
    showStatus(status, error.message, true);
  }
});

function renderStrongestOperation(operationTotals) {
  const totals = operationStatsFromTotals(operationTotals);
  const strongest = OPERATIONS
    .filter(({ key }) => totals[key].attempted > 0)
    .sort((left, right) =>
      (totals[right.key].correct / totals[right.key].attempted) -
      (totals[left.key].correct / totals[left.key].attempted))[0];
  return strongest ? strongest.label : "—";
}
