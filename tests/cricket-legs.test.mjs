/**
 * cricket-legs.test.mjs — Cricket over several legs (js/cricket.js handleCricketLegWin,
 * js/x01.js overlays, js/legStats.js Cricket section).
 *
 * A) Real setup UI + real board clicks, 2 players, best of 3 (= first to 2):
 *    sets hidden for Cricket, leg 1 Dani starts, leg 2 Matze, leg 3 Dani (alternating);
 *    rounds count from the leg starter; undo at the start of a leg does nothing
 *    (like X01: no undo across a leg boundary); leg overlay summary; saved leg docs
 *    (stubbed save) with matchId/legNumber/setNumber + the old Cricket fields; match
 *    overlay TOTAL / LEG n chips + LEG TABLE == hand-calculated values == docs path.
 *    MPR = cricketAvgMarks = closing marks per completed visit (winning visit not in it).
 * B) 1-leg game (default legs 1): straight to the match overlay, no leg overlay, no chips,
 *    no summary panel, no leg info in the title — as before.
 * C) Stats tab with fixture docs: old single Cricket docs (no matchId) + one 3-leg match →
 *    Cricket KPIs still there, trend values (MPR per leg, rounds per won leg, best, rolling),
 *    match list (old docs = 1-leg matches), leg table, 7-day filter, X01 leg list untouched.
 *
 * Usage: npm test -- --only=cricket-legs [--browser=webkit]   (SHOTS=<dir> for screenshots)
 */
import { chromium, webkit } from "playwright";
import { firebaseStubs } from "./fixtures/firebase-stubs.mjs";

const WEBKIT = process.env.BROWSER === "webkit";
const BASE = process.env.BASE || "http://localhost:8973";
const SHOTS = process.env.SHOTS || "";
const ENGINE = WEBKIT ? "webkit" : "chromium";
const STUBS = firebaseStubs("https://stub-storage.test/");
const failures = [];
const check = (cond, msg) => { if (!cond) { failures.push(msg); console.log("  FAIL", msg); } else console.log("  ok ", msg); };
const eq = (a, b, msg) => check(JSON.stringify(a) === JSON.stringify(b), `${msg}${JSON.stringify(a) === JSON.stringify(b) ? "" : ` — got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`}`);

const browser = WEBKIT ? await webkit.launch() : await chromium.launch();
const ctx = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1280, height: 800 } });
await ctx.route((url) => !["localhost", "127.0.0.1"].includes(url.hostname) && /^https?:$/.test(url.protocol), (r) => r.abort());
await ctx.route(/gstatic\.com\/firebasejs\//, (r) => {
  const name = r.request().url().match(/firebase-([a-z-]+?)(?:-compat)?\.js/)?.[1];
  if (!STUBS[name]) return r.abort();
  r.fulfill({ contentType: "text/javascript", headers: { "Access-Control-Allow-Origin": "*" }, body: STUBS[name] });
});
await ctx.route(/recaptcha|unpkg\.com|fonts\.g/, (r) => r.fulfill({ contentType: "text/javascript", body: "" }));
await ctx.exposeBinding("__backend", () => ({}));
await ctx.addInitScript(() => { window.__stubUser = { uid: "owner", isAnonymous: true, providerData: [] }; localStorage.setItem("dart_lang", "de"); localStorage.setItem("dart_onboarding_done", "true"); });
const page = await ctx.newPage();
const pageErrors = [];
page.on("pageerror", (e) => { pageErrors.push(e.message); console.log("  pageerror:", e.message); });
await page.goto(`${BASE}/index.html`, { waitUntil: "load" });
await page.evaluate(() => window.splashPromise);
await page.waitForFunction(() => !!window.dartDB);
await page.evaluate(() => document.querySelectorAll("#onboarding-overlay,.onboarding-overlay").forEach((e) => e.remove()));
await page.evaluate(async () => {
  window.__state = (await import("./js/state.js")).state;
  const players = [{ id: "pid-d", name: "Dani", stats: {} }, { id: "pid-m", name: "Matze", stats: {} }];
  window.__state.allPlayers = players;
  window.dartDB.loadPlayers = async () => players;
  window.dartDB.loadCoopGames = async () => [];
  window.dartDB.loadCoachAnalyses = async () => [];
  window.dartDB.updatePlayerStats = async () => {};
  window.__saved = [];
  window.dartDB.saveGame = async (d) => { window.__saved.push(JSON.parse(JSON.stringify(d))); };
});

// ── helpers: real pointer events on the cricket board ────────────
const click = async (label) => {
  const p = await page.evaluate(async (label) => {
    const { R, CX, CY } = await import("./js/board.js?v=2");
    const SECTORS = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
    const mid = (a, b) => (a + b) / 2;
    let radius, a = 0;
    if (label === "Bull") radius = 0;
    else if (label === "S25") radius = mid(R.bull, R.bull25);
    else if (label === "Miss") { radius = mid(R.dblOut, R.miss); a = Math.PI / 3; }
    else {
      const [, kind, num] = label.match(/^([TD]?)(\d+)$/);
      radius = kind === "T" ? mid(R.triIn, R.triOut) : kind === "D" ? mid(R.dblIn, R.dblOut) : mid(R.triOut, R.dblIn);
      a = (SECTORS.indexOf(Number(num)) * 18 * Math.PI) / 180;
    }
    const svg = document.getElementById("board-svg-cricket");
    const pt = svg.createSVGPoint();
    pt.x = CX + radius * Math.sin(a); pt.y = CY - radius * Math.cos(a);
    const s = pt.matrixTransform(svg.getScreenCTM());
    return { x: s.x, y: s.y };
  }, label);
  await page.mouse.click(p.x, p.y);
};
const cr = () => page.evaluate(() => ({ current: window.__state.cr.current, round: window.__state.cr.round, winner: window.__state.cr.winner, title: document.getElementById("cr-title").textContent }));
/** One visit; fewer than 3 darts end with the button. Winning visits: last=true (no turn change). */
const visit = async (darts, { last = false } = {}) => {
  const before = (await cr()).current;
  for (const d of darts) await click(d);
  if (last) { await page.waitForFunction(() => window.__state.cr.winner != null); return; }
  if (darts.length < 3) await page.click("#cr-next");
  await page.waitForFunction((b) => window.__state.cr.current !== b, before);
};
const M3 = ["Miss", "Miss", "Miss"];
const visible = (id) => page.evaluate((id) => document.getElementById(id).classList.contains("visible"), id);
const rows = (sel) => page.evaluate((sel) => [...document.querySelectorAll(`${sel} tbody tr`)].map((tr) => [...tr.children].map((td) => td.textContent.trim())), sel);
const summary = (sel) => page.evaluate((sel) => {
  const el = document.querySelector(`${sel} [data-cr-summary]`);
  if (!el) return null;
  const row = (k) => { const tr = el.querySelector(`tr[data-k="${k}"]`); return tr ? [...tr.querySelectorAll("td")].slice(1).map((td) => td.textContent.trim()) : null; };
  return { key: el.dataset.crSummary, title: el.querySelector(".tv-leg-label")?.textContent || null, winner: el.querySelector(".cr-sum-winner")?.textContent || "",
    legs: el.querySelector(".cr-sum-legs")?.dataset.legs || null, mpr: row("mpr"), points: row("points"), legsWon: row("legs"), rounds: row("rounds"), time: row("time") };
}, sel);

const openSetup = (legs) => page.evaluate((legs) => {
  const st = window.__state;
  for (const id of ["winner-overlay", "leg-overlay", "set-overlay"]) document.getElementById(id).classList.remove("visible");
  window.showScreen("setup");
  document.getElementById("spielen-cards").style.display = "none";
  document.getElementById("spielen-lokal").classList.add("active");
  document.querySelector('#mode-group [data-value="Cricket"]').click();
  document.querySelector(`#legs-group [data-value="${legs}"]`).click();
  st.selectedPlayers = [st.allPlayers[0], st.allPlayers[1]];
  window.__saved = [];
  const vis = (id) => getComputedStyle(document.getElementById(id)).display !== "none";
  return { setsShown: vis("sets-group"), legsShown: vis("legs-group"), legsLabel: document.getElementById("legs-label").textContent.trim() };
}, legs);

// ── A) best of 3 ─────────────────────────────────────────────────
console.log("A) Cricket best of 3 (first to 2)");
const setup = await openSetup(3);
eq([setup.setsShown, setup.legsShown, setup.legsLabel], [false, true, "LEGS (Best of)"], "setup: Cricket shows legs (best of), hides sets");
await page.evaluate(() => document.getElementById("btn-start").click());
await page.waitForFunction(() => document.getElementById("cricket").classList.contains("active"));
await page.waitForTimeout(150);
let s = await cr();
eq([s.current, s.round, s.title], [0, 1, "Cricket · Leg 1/3 · Runde 1"], "leg 1: Dani starts, title with leg info");
eq(await page.evaluate(() => [window.__state.cfg.totalLegs, window.__state.cfg.legsToWin, window.__state.cfg.totalSets]), [3, 2, 1], "cfg: best of 3 → 2 legs to win, no sets");
check(await page.evaluate(() => document.querySelectorAll("#cr-table .cr-legs").length === 2 && document.querySelector("#cr-table .cr-legs").textContent === "▫▫"), "leg dots in the table header");

// Leg 1 (Dani starts): Dani T20 T19 T18 | Matze miss | Dani T17 T16 T15 | Matze miss | Dani Bull S25 → win, round 3
await visit(["T20", "T19", "T18"]);
await visit(M3);
s = await cr();
eq([s.current, s.round], [0, 2], "leg 1: round 2 after both threw once");
await visit(["T17", "T16", "T15"]);
await visit(M3);
await visit(["Bull", "S25"], { last: true });
await page.waitForTimeout(200);
check(await visible("leg-overlay"), "leg 1 won → leg overlay");
check(!(await visible("winner-overlay")), "leg 1: no match overlay yet");
let sum = await summary("#leg-stats-summary");
eq(sum, { key: "0", title: "LEG 1 WON!", winner: "Dani", legs: "1 : 0", mpr: ["9", "0"], points: ["0", "0"], legsWon: ["1", "0"], rounds: ["3"], time: sum?.time }, "leg 1 summary (MPR 9 = 18 marks / 2 completed visits)");
check(/^\d+:\d\d$/.test(sum?.time?.[0] || ""), "leg 1 summary: time m:ss");
if (SHOTS) await page.locator("#leg-overlay").screenshot({ path: `${SHOTS}/cricket-leg-overlay-${ENGINE}.png` });

await page.evaluate(() => document.getElementById("btn-next-leg").click());
await page.waitForTimeout(150);
s = await cr();
eq([s.current, s.round, s.winner, s.title], [1, 1, null, "Cricket · Leg 2/3 · Runde 1"], "leg 2: Matze starts (alternating), round 1");
await page.evaluate(() => document.getElementById("cr-undo").click());
s = await cr();
eq([s.current, s.round, await page.evaluate(() => window.__state.cfg.legWins)], [1, 1, [1, 0]], "undo at leg start does nothing (no undo across the leg boundary, like X01)");

// Leg 2 (Matze starts): M T20 T20 T19 (6 marks, 60 pts) | D T20 miss miss (3) | M T18 T17 T16 | D miss | M T15 Bull miss | D miss | M S25 → win, round 4
await visit(["T20", "T20", "T19"]);
s = await cr();
eq([s.current, s.round], [0, 1], "leg 2: still round 1 after the starter's visit (rounds count from the leg starter)");
await visit(["T20", "Miss", "Miss"]);
s = await cr();
eq([s.current, s.round], [1, 2], "leg 2: round 2 when Matze is up again");
await visit(["T18", "T17", "T16"]);
await visit(M3);
await visit(["T15", "Bull", "Miss"]);
await visit(M3);
await visit(["S25"], { last: true });
await page.waitForTimeout(200);
check(await visible("leg-overlay"), "leg 2 won → leg overlay");
sum = await summary("#leg-stats-summary");
eq([sum.title, sum.winner, sum.legs, sum.mpr, sum.points, sum.rounds], ["LEG 2 WON!", "Matze", "1 : 1", ["1", "6.7"], ["0", "60"], ["4"]], "leg 2 summary (Matze MPR (6+9+5)/3; T20 T20 T19 = 6 marks, was counted as 3 before)");

await page.evaluate(() => document.getElementById("btn-next-leg").click());
await page.waitForTimeout(150);
s = await cr();
eq([s.current, s.round, s.title], [0, 1, "Cricket · Leg 3/3 · Runde 1"], "leg 3: Dani starts again");
check(await page.evaluate(() => [...document.querySelectorAll("#cr-table .cr-legs")].map((e) => e.textContent).join("|") === "▪▫|▪▫"), "leg dots 1:1");

// Leg 3: D T20 T19 T18 | M T20 miss miss | D T17 T16 T15 | M miss | D Bull Bull (+25) → win, round 3
await visit(["T20", "T19", "T18"]);
await visit(["T20", "Miss", "Miss"]);
await visit(["T17", "T16", "T15"]);
await visit(M3);
await visit(["Bull", "Bull"], { last: true });
await page.waitForTimeout(250);
check(await visible("winner-overlay") && !(await visible("leg-overlay")), "2nd won leg → match overlay");

const saved = await page.evaluate(() => window.__saved);
eq(saved.length, 3, "3 leg docs saved");
const ids = [...new Set(saved.map((d) => d.matchId))];
check(ids.length === 1 && /^m[0-9a-z]+$/.test(ids[0] || ""), `one matchId for all legs (${ids})`);
eq(saved.map((d) => [d.mode, d.legNumber, d.setNumber, d.rounds, d.winner, d.winnerId]), [["Cricket", 1, null, 3, "Dani", "pid-d"], ["Cricket", 2, null, 4, "Matze", "pid-m"], ["Cricket", 3, null, 3, "Dani", "pid-d"]], "docs: mode, legNumber, setNumber, rounds, winner");
eq(saved.map((d) => d.players.map((p) => [p.id, p.winner, p.points, p.cricketAvgMarks, p.cricketRounds])),
  [[["pid-d", true, 0, 9, 3], ["pid-m", false, 0, 0, 3]], [["pid-d", false, 0, 1, 4], ["pid-m", true, 60, 6.7, 4]], [["pid-d", true, 25, 9, 3], ["pid-m", false, 0, 1.5, 3]]],
  "docs: per player id/winner/points/cricketAvgMarks/cricketRounds");
eq(saved.map((d) => d.players.map((p) => Object.keys(p).sort().join(","))[0]), Array(3).fill("cricketAvgMarks,cricketClosed,cricketFirstClosed,cricketRounds,durationSec,id,name,points,scatter,winner"), "docs: Cricket player fields unchanged (no new per-player field)");
eq(saved[0].players[0].cricketClosed, [20, 19, 18, 17, 16, 15, 25], "doc leg 1: closed order");
eq(saved[1].players[1].cricketFirstClosed, 20, "doc leg 2: first closed");

const chips = await page.evaluate(() => ({ labels: [...document.querySelectorAll("#winner-leg-selector .winner-leg-chip")].map((b) => b.textContent.trim()), table: !!document.querySelector("#winner-leg-selector .winner-leg-table-btn"), shown: getComputedStyle(document.getElementById("winner-leg-selector")).display !== "none" }));
eq(chips, { labels: ["TOTAL", "LEG 1", "LEG 2", "LEG 3"], table: true, shown: true }, "match overlay: TOTAL + LEG 1–3 chips + LEG TABLE button");
sum = await summary("#winner-summary");
// TOTAL MPR: Dani visits 9,9 | 3,0,0 | 9,9 = 39/7 = 5.6; Matze 0,0 | 6,9,5 | 3,0 = 23/7 = 3.3
eq([sum.key, sum.winner, sum.legs, sum.mpr, sum.points, sum.legsWon, sum.rounds], ["total", "Dani", "2 : 1", ["5.6", "3.3"], null, ["2", "1"], ["10"]], "TOTAL view: MPR over all visits, legs 2:1, rounds 3+4+3");
const legViews = [];
for (const i of [1, 2, 3]) {
  await page.evaluate((i) => document.querySelectorAll("#winner-leg-selector .winner-leg-chip")[i].click(), i);
  const v = await summary("#winner-summary");
  legViews.push([v.key, v.winner, v.mpr, v.points, v.rounds]);
}
eq(legViews, [["0", "Dani", ["9", "0"], ["0", "0"], ["3"]], ["1", "Matze", ["1", "6.7"], ["0", "60"], ["4"]], ["2", "Dani", ["9", "1.5"], ["25", "0"], ["3"]]], "LEG 1/2/3 chips: winner, MPR, points, rounds");
if (SHOTS) await page.locator("#winner-overlay").screenshot({ path: `${SHOTS}/cricket-match-leg2-${ENGINE}.png` });
await page.evaluate(() => document.querySelector("#winner-leg-selector .winner-leg-table-btn").click());
const ov = await rows("#winner-summary [data-overlay-leg-table]");
console.log("   overlay rows:", JSON.stringify(ov));
eq(ov.map((r) => [r[0], r[1], r[2], r[4], r[5], r[6], r[7]]), [["Leg 1", "Dani", "3", "9", "0", "0", "0"], ["Leg 2", "Matze", "4", "1", "0", "6.7", "60"], ["Leg 3", "Dani", "3", "9", "25", "1.5", "0"]], "LEG TABLE: leg, winner, rounds, Dani MPR/pts, Matze MPR/pts");
check(ov.every((r) => /^\d+:\d\d$/.test(r[3])), "LEG TABLE: time m:ss");
eq(ov.map((r) => r[4]), legViews.map((v) => v[2][0]), "LEG TABLE MPR == LEG n chips");
if (SHOTS) await page.locator("#winner-overlay").screenshot({ path: `${SHOTS}/cricket-match-legtable-${ENGINE}.png` });
const viaDocs = await page.evaluate(async (saved) => {
  const ls = await import("./js/legStats.js");
  const m = ls.groupMatches(saved, { filter: ls.isCricketLeg, legacyByTime: false });
  document.body.insertAdjacentHTML("beforeend", `<div class="leg-stats" id="__vd">${ls.renderCricketLegTable(ls.cricketRowsFromDocs(m[0]))}</div>`);
  return m.length;
}, saved);
eq(viaDocs, 1, "saved docs form one match");
eq(await rows("#__vd"), ov, "saved docs → stats leg table == overlay leg table (incl. time)");
await page.evaluate(() => document.getElementById("__vd").remove());

// ── B) 1 leg = as before ─────────────────────────────────────────
console.log("B) 1-leg Cricket game");
await openSetup(1);
await page.evaluate(() => document.getElementById("btn-start").click());
await page.waitForFunction(() => document.getElementById("cricket").classList.contains("active") && window.__state.cr.round === 1 && window.__state.cr.winner == null);
await page.waitForTimeout(150);
s = await cr();
eq([s.current, s.title], [0, "Cricket · Runde 1"], "1 leg: Dani starts, title without leg info");
check(await page.evaluate(() => !document.querySelector("#cr-table .cr-legs")), "1 leg: no leg dots");
await visit(["T20", "T19", "T18"]);
await visit(M3);
await visit(["T17", "T16", "T15"]);
await visit(M3);
await visit(["Bull", "S25"], { last: true });
await page.waitForTimeout(250);
check(await visible("winner-overlay") && !(await visible("leg-overlay")), "1 leg: straight to the match overlay");
const one = await page.evaluate(() => ({ sum: getComputedStyle(document.getElementById("winner-summary")).display, sel: getComputedStyle(document.getElementById("winner-leg-selector")).display, chips: document.querySelectorAll("#winner-leg-selector button").length }));
eq(one, { sum: "none", sel: "none", chips: 0 }, "1 leg: no summary panel, no chips (as before)");
const s1 = await page.evaluate(() => window.__saved);
eq(s1.map((d) => [d.mode, d.legNumber, d.setNumber, d.rounds, typeof d.matchId, d.players.map((p) => [p.cricketAvgMarks, p.points, p.cricketRounds])]), [["Cricket", 1, null, 3, "string", [[9, 0, 3], [0, 0, 3]]]], "1 leg: one doc (legNumber 1, matchId) with the usual Cricket fields");

// ── C) stats tab with fixtures ───────────────────────────────────
console.log("C) stats tab");
const DAY = 86400000, NOW = Date.now();
const D = "pid-d", Mz = "pid-m";
const crDoc = (ts, winD, d, m, rounds, extra = {}) => ({
  ts, mode: "Cricket", rounds, playerIds: [D, Mz], winner: winD ? "Dani" : "Matze", winnerId: winD ? D : Mz, players: [
    { id: D, name: "Dani", winner: winD, scatter: [], cricketClosed: [], cricketFirstClosed: null, cricketRounds: rounds, ...d },
    { id: Mz, name: "Matze", winner: !winD, scatter: [], cricketClosed: [], cricketFirstClosed: null, cricketRounds: rounds, ...m }],
  durationSec: 0, context: "casual", tournamentId: null, tournamentName: null, ...extra });
const docs = [
  // old single games (no matchId)
  crDoc(NOW - 10 * DAY, true, { cricketAvgMarks: 2.0, points: 60, durationSec: 610 }, { cricketAvgMarks: 1.5, points: 20, durationSec: 610 }, 12),
  crDoc(NOW - 9 * DAY, false, { cricketAvgMarks: 1.8, points: 0, durationSec: 700 }, { cricketAvgMarks: 2.2, points: 45, durationSec: 700 }, 15),
  crDoc(NOW - 8 * DAY, false, { cricketAvgMarks: 0, points: 0, durationSec: 900 }, { cricketAvgMarks: 1.0, points: 0, durationSec: 900 }, 20),
  // new 3-leg match (legs stored out of order)
  crDoc(NOW - 2 * DAY + 1200000, true, { cricketAvgMarks: 3.4, points: 75, durationSec: 260 }, { cricketAvgMarks: 2.6, points: 40, durationSec: 260 }, 7, { matchId: "mC", legNumber: 3, setNumber: null }),
  crDoc(NOW - 2 * DAY, true, { cricketAvgMarks: 3.1, points: 40, durationSec: 300 }, { cricketAvgMarks: 2.0, points: 10, durationSec: 300 }, 8, { matchId: "mC", legNumber: 1, setNumber: null }),
  crDoc(NOW - 2 * DAY + 600000, false, { cricketAvgMarks: 2.6, points: 15, durationSec: 420 }, { cricketAvgMarks: 2.9, points: 90, durationSec: 420 }, 10, { matchId: "mC", legNumber: 2, setNumber: null }),
  // one X01 leg: must stay in the X01 list only
  { ts: NOW - DAY, mode: "501", rounds: 8, playerIds: [D, Mz], winner: "Dani", winnerId: D, context: "casual", matchId: "mX", legNumber: 1, setNumber: null,
    players: [{ id: D, name: "Dani", winner: true, avg3: 60, darts: 24, checkoutAtt: 1, checkoutHit: 1, checkoutScore: 40, scatter: [] }, { id: Mz, name: "Matze", winner: false, avg3: 50, darts: 24, checkoutAtt: 0, checkoutHit: 0, checkoutScore: null, scatter: [] }] },
];
await page.evaluate((docs) => {
  for (const id of ["winner-overlay", "leg-overlay", "set-overlay"]) document.getElementById(id).classList.remove("visible");
  window.showScreen("setup");
  window.dartDB.loadStats = async () => structuredClone(docs);
  window.__docsBefore = JSON.stringify(docs);
}, docs);
const render = (pid, range = "all") => page.evaluate(async ({ pid, range }) => {
  const st = await import("./js/stats.js");
  document.querySelectorAll(".home-tab").forEach((b) => b.dataset.tab === "statistiken" && b.click());
  await new Promise((r) => setTimeout(r, 200));
  st.setStatsSelectedPlayer(pid); st.setStatsRange(range); st.setStatsContext("all");
  await st.loadAndRenderStats();
}, { pid, range });
const trend = () => page.evaluate(() => {
  const el = document.querySelector('#cr-leg-stats [data-trend-mode="Cricket"]');
  if (!el) return null;
  const pts = (k) => [...el.querySelectorAll(`[data-chart="${k}"] .lt-pt title`)].map((x) => x.textContent);
  return { ...Object.fromEntries(Object.entries(el.dataset)), tiles: [...el.querySelectorAll(".stat-card .s-value")].map((x) => x.textContent.trim()),
    mprPts: pts("mpr"), roundPts: pts("rounds"), fewRounds: !!el.querySelector('[data-chart="rounds"][data-trend-hint="few"]') };
});
const crKpis = () => page.evaluate(() => {
  const title = [...document.querySelectorAll(".stats-section-title")].find((e) => e.textContent.trim() === "CRICKET");
  const grid = title?.nextElementSibling;
  return grid ? [...grid.querySelectorAll(".s-value")].map((x) => x.textContent.trim()) : null;
});

await render(null);
check(await page.$('#cr-leg-stats [data-trend-hint="player"]'), "all players: hint to pick a player");
await render(D);
eq(await crKpis(), ["6", "3", "2.6", "36"], "Cricket KPIs still from all docs (old + new): games, wins, Ø marks (0 excluded), darts");
let tr = await trend();
eq([tr.played, tr.won, tr.mprN, tr.mprBest, tr.mprAvg, tr.mprLast, tr.roundsN, tr.roundsBest, tr.roundsAvg, tr.roundsLast], ["6", "3", "5", "3.4", "2.6", "2.6", "3", "7", "9", "9"], "Dani trend: played/won, MPR n/best/Ø/Ø10, rounds n/best/Ø/Ø10");
eq(tr.tiles, ["6", "2.6", "2.6", "3.4", "7", "9", "9"], "Dani trend tiles");
eq(tr.mprPts.map((t) => t.split(" · ").slice(1).join(" · ")), ["2 MPR · Ø10: 2", "1.8 MPR · Ø10: 1.9", "3.1 MPR · Ø10: 2.3", "2.6 MPR · Ø10: 2.4", "3.4 MPR · Ø10: 2.6"], "Dani MPR per leg (time order, 0 excluded) + rolling");
eq(tr.roundPts.map((t) => t.split(" · ").slice(1).join(" · ")), ["12 Runden · Ø10: 12", "8 Runden · Ø10: 10", "7 Runden · Ø10: 9"], "Dani rounds per won leg + rolling");
const mlist = await page.evaluate(() => [...document.querySelectorAll("#cr-leg-stats .lt-match-btn")].map((b) => b.textContent.replace(/\s+/g, " ").trim()));
console.log("   matches:", mlist);
eq(mlist.length, 4, "4 Cricket matches: the 3-leg match + 3 old single games");
check(mlist[0].includes("· Cricket · Dani vs Matze · 3 Legs") && mlist.slice(1).every((l) => l.includes("· 1 Leg")), "newest = 3-leg match, old docs = 1-leg matches");
eq(await page.evaluate(() => document.querySelectorAll("#leg-stats .lt-match").length), 1, "X01 match list: only the X01 match");
await page.evaluate(() => { document.querySelectorAll("#cr-leg-stats .lt-match-btn")[0].click(); document.querySelectorAll("#cr-leg-stats .lt-match-btn")[3].click(); });
eq(await rows('#cr-leg-stats .lt-match[data-match-key="id:mC"]'), [
  ["Leg 1", "Dani", "8", "5:00", "3.1", "40", "2", "10"],
  ["Leg 2", "Matze", "10", "7:00", "2.6", "15", "2.9", "90"],
  ["Leg 3", "Dani", "7", "4:20", "3.4", "75", "2.6", "40"]], "leg table of the 3-leg match (sorted by legNumber)");
const oldKey = await page.evaluate(() => document.querySelectorAll("#cr-leg-stats .lt-match")[3].dataset.matchKey);
eq(await rows(`#cr-leg-stats .lt-match[data-match-key="${oldKey}"]`), [["Leg 1", "Dani", "12", "10:10", "2", "60", "1.5", "20"]], "oldest single game = 1-leg table");
check(await page.evaluate((k) => /Einzelspiel/.test(document.querySelector(`#cr-leg-stats .lt-match[data-match-key="${k}"] .lt-note`).textContent), oldKey), "old game: note 1-leg match");
if (SHOTS) {
  for (const [name, w] of [["ipad", 1180], ["phone", 390]]) {
    await page.setViewportSize({ width: w, height: 3200 });
    await page.waitForTimeout(200);
    await page.locator("#cr-leg-stats").screenshot({ path: `${SHOTS}/stats-cricket-${name}-${ENGINE}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

await render(Mz);
tr = await trend();
eq([tr.played, tr.won, tr.mprN, tr.mprAvg, tr.roundsN, tr.roundsBest, tr.fewRounds], ["6", "3", "6", "2", "3", "10", false], "Matze: MPR over 6 legs (Ø 12.2/6 = 2), 3 won legs, best 10 rounds");

await render(D, "7d");
tr = await trend();
eq([tr.played, tr.won, tr.mprN, tr.mprAvg, tr.roundsN, tr.roundsBest, tr.roundsAvg, tr.fewRounds], ["3", "2", "3", "3", "2", "7", "7.5", true], "7 days: only the 3-leg match; 2 won legs → rounds chart hint");
eq(await page.evaluate((b) => window.__docsBefore === JSON.stringify(b), docs), true, "fixture docs unchanged");

check(!pageErrors.length, `no page errors (${pageErrors.join(" | ")})`);
await browser.close();
if (failures.length) { console.log(`FAILED (${failures.length})\n` + failures.join("\n")); process.exit(1); }
console.log("cricket-legs: all assertions passed");
