/**
 * camStats.js — accuracy of camera autoscoring (stats tab, below the X01/Cricket stats).
 *
 * Reads dart_users/<uid>/camera_samples only when asked (button), so the
 * stats tab costs no extra reads for people without a camera. Per session
 * (= one QR connection) and overall: share of suggestions with the exact
 * field, the right number (ring ignored), the right ring (number ignored),
 * the count of accepted / corrected / manual darts, and a hit map of the
 * corrections (dot = confirmed hit, line from the camera's suggestion).
 * Undone and dismissed samples do not count.
 */
import { t } from "./i18n.js?v=3";
import { drawMiniBoard } from "./board.js?v=2";
import { compareLabels } from "./camVision.js";

const T = (k, vars = {}) => Object.entries(vars).reduce((s, [a, b]) => s.replaceAll(`{${a}}`, b), t(k));
const pct = (a, b) => (b ? `${Math.round(a / b * 100)} %` : "–");

/** Aggregates samples: rows per session (newest first) + total. Exported for tests. */
export function cameraAccuracy(samples) {
  const blank = () => ({ darts: 0, sugg: 0, exact: 0, number: 0, ring: 0, accepted: 0, corrected: 0, manual: 0, ts: 0 });
  const by = new Map(), total = blank(), wrong = [];
  for (const s of samples) {
    if (s.undone || s.outcome === "dismissed" || !s.final) continue;
    const r = by.get(s.sessionId) || { id: s.sessionId, ...blank() };
    by.set(s.sessionId, r);
    for (const x of [r, total]) {
      x.darts++; x.ts = Math.max(x.ts, s.ts || 0);
      if (s.outcome in x) x[s.outcome]++;
      const c = s.suggestion ? compareLabels(s.suggestion.label, s.final.label) : null;
      if (c) { x.sugg++; if (c.exact) x.exact++; if (c.number) x.number++; if (c.ring) x.ring++; }
    }
    if (s.suggestion && s.suggestion.label !== s.final.label && s.final.svgX != null) wrong.push(s);
  }
  return { sessions: [...by.values()].sort((a, b) => b.ts - a.ts), total, wrong };
}

function sessionLabel(r) {
  const d = new Date(r.ts);
  return `${d.toLocaleDateString(undefined, { day: "2-digit", month: "2-digit", year: "2-digit" })} ${d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
}
const row = (label, r, cls = "") => `<tr class="${cls}"><td>${label}</td><td>${r.darts}</td><td>${pct(r.exact, r.sugg)}</td><td>${pct(r.number, r.sugg)}</td><td>${pct(r.ring, r.sugg)}</td><td>${r.accepted} / ${r.corrected} / ${r.manual}</td></tr>`;

async function load(box) {
  box.querySelector("button").disabled = true;
  let samples = [];
  try { samples = await window.dartDB.loadCameraSamples(); }
  catch (e) { box.innerHTML = head() + `<div class="stats-loading">${t("fehler_prefix")}${e.message}</div>`; return; }
  const acc = cameraAccuracy(samples);
  if (!acc.total.darts) { box.innerHTML = head() + `<div class="stats-loading">${t("cam_stats_leer")}</div>`; return; }
  box.innerHTML = head() + `
    <table><thead><tr><th>${t("cam_h_sitzung")}</th><th>${t("cam_h_darts")}</th><th>${t("cam_h_exakt")}</th><th>${t("cam_h_zahl")}</th><th>${t("cam_h_ring")}</th><th>${t("cam_h_aktion")}</th></tr></thead>
    <tbody>${row(t("cam_stats_gesamt"), acc.total, "total")}${acc.sessions.map((r) => row(sessionLabel(r), r)).join("")}</tbody></table>
    <div class="stats-loading" style="margin-top:6px">${T("cam_stats_basis", { n: acc.total.sugg, m: acc.total.darts })}</div>
    ${acc.wrong.length ? `<div class="stats-section-title" style="margin-top:12px">${t("cam_stats_karte")}</div><svg class="cam-map" id="cam-map"></svg>` : ""}`;
  const svg = box.querySelector("#cam-map");
  if (svg) {
    drawMiniBoard(svg, acc.wrong.map((s) => ({ x: s.final.svgX, y: s.final.svgY, v: 2, l: s.final.label })), 4);
    const ns = "http://www.w3.org/2000/svg";
    for (const s of acc.wrong.slice(0, 600)) {
      const l = document.createElementNS(ns, "line");
      Object.entries({ x1: s.suggestion.svgX, y1: s.suggestion.svgY, x2: s.final.svgX, y2: s.final.svgY, stroke: "#4fd1c5", "stroke-width": "1.2", opacity: ".8" }).forEach(([k, v]) => l.setAttribute(k, v));
      svg.appendChild(l);
    }
  }
}
const head = () => `<div class="stats-section-title" style="margin-top:18px">📷 ${t("cam_stats_titel")}</div><button class="time-btn" id="btn-cam-acc">${t("cam_stats_laden")}</button>`;

export function initCameraStats() {
  const box = document.getElementById("cam-accuracy");
  if (!box) return;
  box.innerHTML = head();
  box.addEventListener("click", (e) => { if (e.target.closest("#btn-cam-acc") && window.dartDB) load(box); });
}
