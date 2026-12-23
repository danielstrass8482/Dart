/**
 * leg-stats.test.mjs — X01 leg statistics (js/legStats.js): darts-per-leg trend
 * and per-match leg table, in the stats tab and in the match-end overlay.
 *
 * A) Stats tab with fixture docs (real app, Firebase SDK stubbed, dartDB.loadStats
 *    answered by the test), players Dani + Matze:
 *    - 3 old 501 legs (2026-10, no `darts`, no matchId; Dani won 2) → excluded, hint "2 older"
 *    - 6 solo 501 legs of Dani (darts 30 each, no matchId) → grouped by time
 *    - match A: matchId, 3 legs, no sets            Dani won L1 (18) + L3 (24)
 *    - match B: matchId, 5 legs, sets (S1 L1–L3, S2 L1–L2) Dani won 15, 30, 12, 21
 *    - 2 won 301 legs of Dani → 301 block hidden ("needs 3")
 *    Expected 501 (all):  n 12, best 12, Ø 25, Ø last 10 = 24
 *    Expected 501 (7 d):  n 6,  best 12, Ø 20, Ø last 10 = 20, rolling 18,21,19,21.8,19.8,20
 *    Leg tables of A and B: every cell = hand-calculated rows below.
 * B) Match-end overlay: a real best-of-3 match (start 100) through x01.js →
 *    LEG TABLE button rows == legStatsHistory == every LEG n chip (darts header),
 *    saved docs carry one matchId, legNumber 1..3, setNumber null, checkoutScore;
 *    the same docs through the stats-tab path give identical rows. Plus a sets
 *    match (best of 3 sets, 1 leg each) → labels "Set n · Leg 1".
 *
 * Usage: npm test -- --only=leg-stats [--browser=webkit]   (SHOTS=<dir> for screenshots)
 */
import { chromium, webkit } from "playwright";
import { firebaseStubs } from "./fixtures/firebase-stubs.mjs";

const WEBKIT = process.env.BROWSER === "webkit";
const BASE = process.env.BASE || "http://localhost:8973";
const SHOTS = process.env.SHOTS || "";
const STUBS = firebaseStubs("https://stub-storage.test/");
const failures = [];
const check = (cond, msg) => { if (!cond) { failures.push(msg); console.log("  FAIL", msg); } else console.log("  ok ", msg); };
const eq = (a, b, msg) => check(JSON.stringify(a) === JSON.stringify(b), `${msg}${JSON.stringify(a) === JSON.stringify(b) ? "" : ` — got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`}`);

// ── Fixtures ─────────────────────────────────────────────────────
const DAY = 86400000, NOW = Date.now();
const D = "pid-d", M = "pid-m";
const pl = (id, name, o) => ({ id, name, scatter: [], doubleStats: {}, first9: null, best3: 60, ...o });
const leg2 = (ts, winD, d, m, extra = {}) => ({
  ts, mode: "501", rounds: 8, playerIds: [D, M], winner: winD ? "Dani" : "Matze", winnerId: winD ? D : M, context: "casual", ...extra,
  players: [pl(D, "Dani", { winner: winD, ...d }), pl(M, "Matze", { winner: !winD, ...m })],
});
const docs = [];
// New count (docs since 2026-12-23): twice as many darts at a double as chances, so the two figures differ.
const withFinish = (p) => ({ ...p, dartsAtDouble: 2 * p.checkoutAtt, checkoutHits: p.checkoutHit, finishChances: p.checkoutAtt, finishChancesWon: p.checkoutHit });
const OLD_LEGS = 3;
// old (before darts were counted)
const OLD = Date.UTC(2026, 9, 1, 18);
docs.push(leg2(OLD, true, { avg3: 40.1, checkoutAtt: 2, checkoutHit: 1 }, { avg3: 35, checkoutAtt: 1, checkoutHit: 0 }));
docs.push(leg2(OLD + 600000, false, { avg3: 38, checkoutAtt: 0, checkoutHit: 0 }, { avg3: 41, checkoutAtt: 3, checkoutHit: 1 }));
docs.push(leg2(OLD + 1200000, true, { avg3: 44, checkoutAtt: 1, checkoutHit: 1 }, { avg3: 30, checkoutAtt: 0, checkoutHit: 0 }));
// solo legs with darts, no matchId
for (let i = 0; i < 6; i++) docs.push({ ts: NOW - 20 * DAY + i * 600000, mode: "501", rounds: 10, playerIds: [D], winner: "Dani", winnerId: D, context: "training",
  players: [pl(D, "Dani", { winner: true, darts: 30, avg3: 50.1, checkoutAtt: 1, checkoutHit: 1 })] });
// match A (no sets)
const A = NOW - 2 * DAY;
docs.push(leg2(A, true, { darts: 18, avg3: 83.5, checkoutAtt: 2, checkoutHit: 1, checkoutScore: 40 }, { darts: 15, avg3: 70.2, checkoutAtt: 0, checkoutHit: 0, checkoutScore: null }, { matchId: "mA", legNumber: 1, setNumber: null }));
docs.push(leg2(A + 600000, false, { darts: 21, avg3: 60, checkoutAtt: 3, checkoutHit: 0, checkoutScore: null }, { darts: 21, avg3: 71.6, checkoutAtt: 1, checkoutHit: 1, checkoutScore: 81 }, { matchId: "mA", legNumber: 2, setNumber: null }));
docs.push(leg2(A + 1200000, true, { darts: 24, avg3: 62.6, checkoutAtt: 4, checkoutHit: 1, checkoutScore: 16 }, { darts: 22, avg3: 55, checkoutAtt: 2, checkoutHit: 0, checkoutScore: null }, { matchId: "mA", legNumber: 3, setNumber: null }));
// match B (sets) — the last two docs are listed out of order in the array
const B = NOW - 1 * DAY;
const bLegs = [
  [1, 1, true, 15, 100.2, 1, 1, 121, 15, 90, 0, 0],
  [1, 2, false, 20, 70, 2, 0, null, 18, 83.5, 1, 1],
  [1, 3, true, 30, 50.1, 6, 1, 2, 30, 48, 3, 0],
  [2, 1, true, 12, 125.3, 1, 1, 141, 9, 99, 0, 0],
  [2, 2, true, 21, 71.6, 2, 1, 36, 21, 66.6, 2, 0],
];
bLegs.forEach(([s, l, winD, dd, da, dAtt, dHit, dCo, md, ma, mAtt, mHit], i) => docs.push(leg2(B + i * 600000, winD,
  { darts: dd, avg3: da, checkoutAtt: dAtt, checkoutHit: dHit, checkoutScore: winD ? dCo : null },
  { darts: md, avg3: ma, checkoutAtt: mAtt, checkoutHit: mHit, checkoutScore: winD ? null : dCo },
  { matchId: "mB", legNumber: l, setNumber: s })));
[docs[docs.length - 1], docs[docs.length - 2]] = [docs[docs.length - 2], docs[docs.length - 1]];
// 301: only 2 won legs
docs.push({ ...leg2(NOW - 3 * DAY, true, { darts: 15, avg3: 60.2, checkoutAtt: 1, checkoutHit: 1, checkoutScore: 20 }, { darts: 15, avg3: 50, checkoutAtt: 0, checkoutHit: 0 }, { matchId: "m3", legNumber: 1, setNumber: null }), mode: "301" });
docs.push({ ...leg2(NOW - 3 * DAY + 600000, true, { darts: 18, avg3: 50.2, checkoutAtt: 1, checkoutHit: 1, checkoutScore: 2 }, { darts: 15, avg3: 50, checkoutAtt: 0, checkoutHit: 0 }, { matchId: "m3", legNumber: 2, setNumber: null }), mode: "301" });
// Cricket must not appear
docs.push({ ts: NOW - DAY, mode: "Cricket", playerIds: [D, M], winnerId: D, players: [{ id: D, name: "Dani", winner: true, cricketAvgMarks: 2 }, { id: M, name: "Matze", winner: false, cricketAvgMarks: 1 }] });

docs.forEach((g, i) => { if (i >= OLD_LEGS && g.mode !== "Cricket") g.players = g.players.map(withFinish); });
// Expected leg tables: [label, winner, Dani darts, Ø, checkout quote, finish chances, Matze …]
const q = (h, a, co) => [`${co ? `${co} · ` : ""}${a ? `${Math.round(h / (2 * a) * 100)} %` : "—"} (${h}/${2 * a})`, a ? `${h}/${a} (${Math.round(h / a * 100)} %)` : "0/0"];
const EXPECT_A = [
  ["Leg 1", "Dani", "18", "83.5", ...q(1, 2, 40), "15", "70.2", ...q(0, 0)],
  ["Leg 2", "Matze", "21", "60", ...q(0, 3), "21", "71.6", ...q(1, 1, 81)],
  ["Leg 3", "Dani", "24", "62.6", ...q(1, 4, 16), "22", "55", ...q(0, 2)],
];
const EXPECT_B = [
  ["Set 1 · Leg 1", "Dani", "15", "100.2", ...q(1, 1, 121), "15", "90", ...q(0, 0)],
  ["Set 1 · Leg 2", "Matze", "20", "70", ...q(0, 2), "18", "83.5", ...q(1, 1)], // Matze's finish score not stored → hits/attempts only
  ["Set 1 · Leg 3", "Dani", "30", "50.1", ...q(1, 6, 2), "30", "48", ...q(0, 3)],
  ["Set 2 · Leg 1", "Dani", "12", "125.3", ...q(1, 1, 141), "9", "99", ...q(0, 0)],
  ["Set 2 · Leg 2", "Dani", "21", "71.6", ...q(1, 2, 36), "21", "66.6", ...q(0, 2)],
];
const EXPECT_OLD = [
  ["Leg 1", "Dani", "—", "40.1", "—", "—", "—", "35", "—", "—"],
  ["Leg 2", "Matze", "—", "38", "—", "—", "—", "41", "—", "—"],
  ["Leg 3", "Dani", "—", "44", "—", "—", "—", "30", "—", "—"],
];

// ── Browser ──────────────────────────────────────────────────────
const browser = WEBKIT ? await webkit.launch() : await chromium.launch();
const ctx = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1180, height: 820 } });
await ctx.route((url) => !["localhost", "127.0.0.1"].includes(url.hostname) && /^https?:$/.test(url.protocol), (r) => r.abort());
await ctx.route(/gstatic\.com\/firebasejs\//, (r) => {
  const name = r.request().url().match(/firebase-([a-z-]+?)(?:-compat)?\.js/)?.[1];
  if (!STUBS[name]) return r.abort();
  r.fulfill({ contentType: "text/javascript", headers: { "Access-Control-Allow-Origin": "*" }, body: STUBS[name] });
});
await ctx.route(/recaptcha|unpkg\.com|fonts\.g/, (r) => r.fulfill({ contentType: "text/javascript", body: "" }));
await ctx.exposeBinding("__backend", () => ({}));
await ctx.addInitScript(() => { window.__stubUser = { uid: "owner", isAnonymous: true, providerData: [] }; localStorage.setItem("dart_lang", "de"); });
const page = await ctx.newPage();
const pageErrors = [];
page.on("pageerror", (e) => { pageErrors.push(e.message); console.log("  pageerror:", e.message); });
await page.goto(`${BASE}/index.html`, { waitUntil: "load" });
await page.evaluate(() => window.splashPromise);
await page.waitForFunction(() => !!window.dartDB);
await page.evaluate(() => document.querySelectorAll("#onboarding-overlay,.onboarding-overlay").forEach((e) => e.remove()));

await page.evaluate(async (docs) => {
  const { state } = await import("./js/state.js");
  const players = [{ id: "pid-d", name: "Dani", stats: {} }, { id: "pid-m", name: "Matze", stats: {} }];
  state.allPlayers = players;
  window.dartDB.loadPlayers = async () => players;
  window.dartDB.loadStats = async () => structuredClone(docs);
  window.dartDB.loadCoopGames = async () => [];
  window.dartDB.loadCoachAnalyses = async () => [];
  window.__docsBefore = JSON.stringify(docs);
}, docs);

const render = (pid, range = "all") => page.evaluate(async ({ pid, range }) => {
  const st = await import("./js/stats.js");
  document.querySelectorAll(".home-tab").forEach((b) => b.dataset.tab === "statistiken" && b.click());
  await new Promise((r) => setTimeout(r, 200));
  st.setStatsSelectedPlayer(pid); st.setStatsRange(range); st.setStatsContext("all");
  await st.loadAndRenderStats();
}, { pid, range });

const trend = (mode) => page.evaluate((mode) => {
  const el = document.querySelector(`#leg-stats [data-trend-mode="${mode}"]`);
  if (!el) return null;
  const svg = el.querySelector("svg.lt-chart");
  return { n: +el.dataset.n, best: el.dataset.best, avg: el.dataset.avg, last: el.dataset.last, missing: +el.dataset.missing,
    hint: el.querySelector("[data-trend-hint]")?.dataset.trendHint || null, dots: svg ? svg.querySelectorAll(".lt-pt").length : 0,
    titles: svg ? [...svg.querySelectorAll(".lt-pt title")].map((x) => x.textContent) : [],
    tiles: [...el.querySelectorAll(".stat-card .s-value")].map((x) => x.textContent.trim()), note: el.querySelector(".lt-note")?.textContent || "" };
}, mode);

const tableRows = (sel) => page.evaluate((sel) => [...document.querySelectorAll(`${sel} tbody tr`)].map((tr) => [...tr.children].map((td) => td.textContent.trim())), sel);
const openMatch = (label) => page.evaluate((label) => {
  const btn = [...document.querySelectorAll("#leg-stats .lt-match-btn")].find((b) => b.textContent.includes(label));
  if (!btn) return null;
  btn.click();
  return btn.parentElement.dataset.matchKey;
}, label);

console.log("A) stats tab");
await render(null);
check(await page.$('#leg-stats [data-trend-hint="player"]'), "all players: hint to pick a player, no trend");

await render(D);
let t5 = await trend("501");
eq([t5.n, t5.best, t5.avg, t5.last, t5.missing], [12, "12", "25", "24", 2], "501 all: n/best/Ø/Ø last 10/excluded old");
eq(t5.tiles, ["12", "12", "24", "25"], "501 all: tiles legs/best/Ø10/Ø");
eq(t5.dots, 12, "501 all: one dot per won leg with darts");
check(/2 ältere gewonnene Legs ohne Dart-Zählung/.test(t5.note) && /Nur gewonnene Legs/.test(t5.note) && /22\.11\.2026/.test(t5.note), "501 all: note says won legs only, since 22.11.2026, 2 old excluded");
const t3 = await trend("301");
eq([t3.n, t3.hint, t3.dots], [2, "few", 0], "301: 2 legs → hidden with 'needs 3' hint");
check(!(await page.$('#leg-stats [data-trend-mode="Cricket"]')), "no Cricket trend");

const matchLabels = await page.evaluate(() => [...document.querySelectorAll("#leg-stats .lt-match-btn")].map((b) => b.textContent.replace(/\s+/g, " ").trim()));
console.log("   matches:", matchLabels);
eq(matchLabels.length, 5, "5 matches, newest first: B, A, 301, solo group, old group (Cricket not listed)");
check(matchLabels[0].includes("· 501 · Dani vs Matze · 5 Legs") && !matchLabels[0].includes("nach Zeit"), "newest = match B, 5 legs, by matchId");
check(matchLabels[1].includes("· 501 · Dani vs Matze · 3 Legs") && !matchLabels[1].includes("nach Zeit"), "then match A, 3 legs");
check(matchLabels[2].includes("· 301 ·") && matchLabels[2].includes("2 Legs"), "then the 301 match");
check(matchLabels[3].includes("· 501 · Dani · 6 Legs") && matchLabels[3].includes("nach Zeit gruppiert"), "solo legs: one time-grouped match");
check(matchLabels[4].includes("3 Legs") && matchLabels[4].includes("nach Zeit gruppiert"), "old legs: one time-grouped match");

await page.evaluate(() => document.querySelectorAll("#leg-stats .lt-match-btn")[0].click());
await page.evaluate(() => document.querySelectorAll("#leg-stats .lt-match-btn")[1].click());
await page.evaluate(() => document.querySelectorAll("#leg-stats .lt-match-btn")[4].click());
eq(await tableRows('#leg-stats .lt-match[data-match-key="id:mB"]'), EXPECT_B, "leg table match B (sets, saved out of order)");
eq(await tableRows('#leg-stats .lt-match[data-match-key="id:mA"]'), EXPECT_A, "leg table match A");
const oldKey = await page.evaluate(() => document.querySelectorAll("#leg-stats .lt-match")[4].dataset.matchKey);
eq(await tableRows(`#leg-stats .lt-match[data-match-key="${oldKey}"]`), EXPECT_OLD, "leg table old legs: darts —, labels by order");
check(await page.evaluate((k) => /vor 22\.11\.2026/.test(document.querySelector(`#leg-stats .lt-match[data-match-key="${k}"] .lt-note`).textContent)
  && /nach Spielern und Zeit/.test(document.querySelector(`#leg-stats .lt-match[data-match-key="${k}"] .lt-note`).textContent), oldKey), "old legs: note explains missing darts + time grouping");
if (SHOTS) {
  for (const [name, w] of [["ipad", 1180], ["phone", 390]]) {
    await page.setViewportSize({ width: w, height: 3000 });
    await page.waitForTimeout(200);
    await page.locator("#leg-stats").screenshot({ path: `${SHOTS}/stats-leg-${name}-${WEBKIT ? "webkit" : "chromium"}.png` });
  }
  await page.setViewportSize({ width: 1180, height: 820 });
}

await page.evaluate(() => { const b = [...document.querySelectorAll(".time-btn[data-range]")].find((x) => x.dataset.range === "7d"); b.click(); });
await page.waitForFunction(() => document.querySelector('#leg-stats [data-trend-mode="501"]')?.dataset.n === "6", null, { timeout: 5000 }).catch(() => {});
t5 = await trend("501");
eq([t5.n, t5.best, t5.avg, t5.last, t5.missing], [6, "12", "20", "20", 0], "501 7 days (real time button): n/best/Ø/Ø10/excluded");
eq(t5.titles.map((s) => s.split("Ø10: ")[1]), ["18", "21", "19", "21.8", "19.8", "20"], "501 7 days: rolling average per leg");
eq(t5.titles.map((s) => +s.split(" · ")[1].split(" ")[0]), [18, 24, 15, 30, 12, 21], "501 7 days: darts per won leg in time order");

await render(M);
const tm = await trend("501");
eq([tm.n, tm.hint, tm.missing], [2, "few", 1], "Matze: 2 won legs with darts (A L2 81, B S1L2) → hint; 1 old excluded");
eq(await page.evaluate((b) => JSON.stringify(b) === window.__docsBefore, docs), true, "fixture docs unchanged");

// ── B) match-end overlay ─────────────────────────────────────────
console.log("B) match-end overlay");
const playMatch = (sets) => page.evaluate(async (sets) => {
  const { state } = await import("./js/state.js");
  const x01 = await import("./js/x01.js?v=2");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  for (const id of ["winner-overlay", "leg-overlay", "set-overlay"]) document.getElementById(id).classList.remove("visible");
  document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
  document.getElementById("x01").classList.add("active");
  window.__saved = [];
  window.dartDB.saveGame = async (d) => { window.__saved.push(JSON.parse(JSON.stringify(d))); };
  state.allPlayers = [{ id: "pid-d", name: "Dani" }, { id: "pid-m", name: "Matze" }];
  const per = (v) => [structuredClone(v), structuredClone(v)];
  state.cfg = { mode: "501", startScore: 100, players: ["Dani", "Matze"], playerIds: ["pid-d", "pid-m"], isBot: [false, false], botLevel: "none",
    totalSets: sets ? 3 : 1, setsToWin: sets ? 2 : 1, setWins: per(0), currentSet: 1,
    totalLegs: sets ? 1 : 3, legsToWin: sets ? 1 : 2, legWins: per(0), currentLeg: 1,
    rounds: 20, healthData: null, currentLegStarter: 0, nextLegStarter: 0, firstLegStarter: 0, context: "casual",
    accumulated: { turnScores: per([]), historicThrows: per([]), checkoutAttempts: per(0), checkoutHits: per(0), checkoutScores: per([]), first9: per(null) },
    legStatsHistory: [] };
  await x01.startX01(0);
  const hit = (l, s) => x01.processX01Hit(l === "M" ? { label: "Miss", score: 0, miss: true } : { label: l, score: s }, null, null);
  // leg scripts (start 100): [thrower turns...]; "w" waits for the turn change
  const legs = [
    // L1: Dani 20 20 20 | Matze miss×3 | Dani miss, D20 (checkout 40)
    [["20", 20], ["20", 20], ["20", 20], "w", ["M"], ["M"], ["M"], "w", ["M"], ["D20", 40]],
    // L2 (Matze starts): Matze 60 0 0 | Dani miss×3 | Matze D20 (40)
    [["T20", 60], ["M"], ["M"], "w", ["M"], ["M"], ["M"], "w", ["D20", 40]],
    // L3 (Dani starts): Dani T20, 20, D10 = 100 in one visit (checkout = visit score 100)
    [["T20", 60], ["20", 20], ["D10", 20]],
  ];
  for (let li = 0; li < legs.length; li++) {
    for (const step of legs[li]) {
      if (step === "w") { await sleep(1300); continue; }
      hit(...step); await sleep(40);
    }
    await sleep(500);
    if (document.getElementById("winner-overlay").classList.contains("visible")) break;
    if (document.getElementById("set-overlay").classList.contains("visible")) document.getElementById("btn-next-set").click();
    else document.getElementById("btn-next-leg").click();
    await sleep(700);
  }
  return { saved: window.__saved, history: state.cfg.legStatsHistory.map((h) => ({ label: h.label, w: h.winnerIdx, darts: h.darts })) };
}, sets);

let res = await playMatch(false);
check(await page.evaluate(() => document.getElementById("winner-overlay").classList.contains("visible")), "best-of-3: match overlay shown");
eq(res.history.map((h) => [h.label, h.w, h.darts]), [["Leg 1", 0, [5, 3]], ["Leg 2", 1, [3, 4]], ["Leg 3", 0, [3, 0]]], "legStatsHistory (hand-checked darts)");
const ids = [...new Set(res.saved.map((d) => d.matchId))];
check(ids.length === 1 && /^m[0-9a-z]+$/.test(ids[0]), `saved legs share one matchId (${ids})`);
eq(res.saved.map((d) => [d.legNumber, d.setNumber]), [[1, null], [2, null], [3, null]], "saved legNumber/setNumber");
eq(res.saved.map((d) => d.players.map((p) => p.checkoutScore)), [[40, null], [null, 40], [100, null]], "saved checkoutScore = finishing visit (winner only)");

const chipDarts = await page.evaluate(async () => {
  const out = [];
  const chips = [...document.querySelectorAll("#winner-leg-selector .winner-leg-chip")];
  for (const c of chips.slice(1)) { c.click(); await new Promise((r) => setTimeout(r, 120)); const d = document.querySelector("#winner-summary .tv-result-darts"); out.push(d ? [d.dataset.left, d.dataset.right] : null); }
  return { out, n: chips.length, hasBtn: !!document.querySelector("#winner-leg-selector .winner-leg-table-btn") };
});
eq(chipDarts.n, 4, "chip row unchanged: TOTAL + 3 legs");
check(chipDarts.hasBtn, "LEG TABLE button next to the chips");
await page.evaluate(() => document.querySelector("#winner-leg-selector .winner-leg-table-btn").click());
const ovRows = await tableRows("#winner-summary [data-overlay-leg-table]");
console.log("   overlay rows:", JSON.stringify(ovRows));
eq(ovRows.map((r) => [r[0], r[1], r[2], r[6]]), [["Leg 1", "Dani", "5", "3"], ["Leg 2", "Matze", "3", "4"], ["Leg 3", "Dani", "3", "0"]], "overlay table: labels, winner, darts");
// LEG 3: Matze never threw, so the chip view shows only Dani (no DARTS a:b header) — compare legs 1–2.
eq(ovRows.slice(0, 2).map((r) => [r[2], r[6]]), chipDarts.out.slice(0, 2), "overlay table darts == LEG 1/2 chips (DARTS a:b)");
// Ø: L1 Dani (60+40)/2 = 50, Matze one visit of 0 = 0; L3 Matze never threw → "—".
// Darts at a double: L1 Dani 40 left → Miss, D20 = 2 darts; L2 Matze 40 left after T20 → Miss, Miss, then D20 = 3;
// L3 Dani 40 left → 20, then D10 = 2 (every dart at an even rest ≤ 40 counts). Finish chances: every visit (start score 100, then 40).
eq(ovRows.map((r) => [r[3], r[4], r[5], r[7], r[8], r[9]]), [["50", "40 · 50 % (1/2)", "1/2 (50 %)", "0", "— (0/0)", "0/1 (0 %)"], ["0", "— (0/0)", "0/1 (0 %)", "50", "40 · 33 % (1/3)", "1/2 (50 %)"], ["100", "100 · 50 % (1/2)", "1/1 (100 %)", "—", "— (0/0)", "0/0"]], "overlay table Ø + checkout (hand-calculated)");
if (SHOTS) await page.locator("#winner-summary").screenshot({ path: `${SHOTS}/overlay-leg-table-${WEBKIT ? "webkit" : "chromium"}.png` });

// The same legs through the stats-tab path (saved docs) give the same rows.
const viaDocs = await page.evaluate(async (saved) => {
  const ls = await import("./js/legStats.js");
  const m = ls.groupMatches(saved);
  document.body.insertAdjacentHTML("beforeend", `<div class="leg-stats" id="__vd">${ls.renderLegTable(ls.legRowsFromDocs(m[0]))}</div>`);
  return m.length;
}, res.saved);
eq(viaDocs, 1, "saved docs form one match");
eq(await tableRows("#__vd"), ovRows, "saved docs → stats leg table == overlay leg table");

res = await playMatch(true);
eq(res.history.map((h) => h.label), ["Set 1 · Leg 1", "Set 2 · Leg 1", "Set 3 · Leg 1"], "sets match: legStatsHistory labels");
eq(res.saved.map((d) => [d.setNumber, d.legNumber]), [[1, 1], [2, 1], [3, 1]], "sets match: saved setNumber/legNumber");
await page.evaluate(() => document.querySelector("#winner-leg-selector .winner-leg-table-btn")?.click());
eq((await tableRows("#winner-summary [data-overlay-leg-table]")).map((r) => r[0]), ["Set 1 · Leg 1", "Set 2 · Leg 1", "Set 3 · Leg 1"], "sets match: overlay table labels");
await page.evaluate(async (saved) => { const ls = await import("./js/legStats.js"); document.getElementById("__vd").innerHTML = ls.renderLegTable(ls.legRowsFromDocs(ls.groupMatches(saved)[0])); }, res.saved);
eq(await tableRows("#__vd"), await tableRows("#winner-summary [data-overlay-leg-table]"), "sets match: docs table == overlay table");

check(!pageErrors.length, `no page errors (${pageErrors.join(" | ")})`);
await browser.close();
if (failures.length) { console.log(`FAILED (${failures.length})\n` + failures.join("\n")); process.exit(1); }
console.log("leg-stats: all assertions passed");
