/**
 * coach-fixes.test.mjs — report 009: coach data correctness.
 *  1. left/right/up/down drift follows the physical board (player's view)
 *  2. MATCH chip = figures of all legs
 *  3. answers are saved after a real success only (no text check)
 *  4. trend/drift data is loaded on demand (statistics tab never opened)
 * Strictly offline: Firebase SDK stubbed, coach Function answered by the test.
 * Usage: npm test -- --only=coach-fixes
 */
import { chromium as _chromium, webkit } from "playwright";
import { firebaseStubs } from "./fixtures/firebase-stubs.mjs";
const WEBKIT = process.env.BROWSER === "webkit";
const BASE = process.env.BASE || "http://localhost:8973";
const STUBS = firebaseStubs("https://stub-storage.test/");
const failures = [];
const check = (cond, msg) => { if (!cond) { failures.push(msg); console.log("  FAIL", msg); } else console.log("  ok ", msg); };

const requests = [];
let answer = { status: 200, text: "STUB-ANALYSE" };
const browser = WEBKIT ? await webkit.launch() : await _chromium.launch();
const ctx = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1180, height: 820 } });
await ctx.route((url) => !["localhost", "127.0.0.1"].includes(url.hostname) && /^https?:$/.test(url.protocol), (r) => r.abort());
await ctx.route(/gstatic\.com\/firebasejs\//, (r) => {
  const name = r.request().url().match(/firebase-([a-z-]+?)(?:-compat)?\.js/)?.[1];
  if (!STUBS[name]) return r.abort();
  r.fulfill({ contentType: "text/javascript", headers: { "Access-Control-Allow-Origin": "*" }, body: STUBS[name] });
});
await ctx.route(/recaptcha|unpkg\.com|fonts\.g/, (r) => r.fulfill({ contentType: "text/javascript", body: "" }));
await ctx.route(/cloudfunctions\.net|\.a\.run\.app/, async (r) => {
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" };
  if (r.request().method() !== "POST" || !r.request().url().includes("dartcoach-")) return r.fulfill({ headers: cors, contentType: "application/json", body: "{}" });
  requests.push(r.request().postDataJSON());
  if (answer.status !== 200) return r.fulfill({ status: answer.status, headers: cors, contentType: "text/plain", body: "boom" });
  r.fulfill({ headers: cors, contentType: "application/json", body: JSON.stringify({ content: [{ type: "text", text: answer.text }] }) });
});
await ctx.exposeBinding("__backend", () => ({}));
await ctx.addInitScript(() => { window.__stubUser = { uid: "owner", isAnonymous: true, providerData: [] }; localStorage.setItem("dart_lang", "de"); });
const page = await ctx.newPage();
const pageErrors = [];
page.on("pageerror", (e) => { pageErrors.push(e.message); console.log("  pageerror:", e.message); });
await page.goto(`${BASE}/index.html`, { waitUntil: "load" });
await page.evaluate(() => window.splashPromise);
await page.waitForFunction(() => !!window.dartDB && !!window._buildCoachPlayerSelector);

// ── 1. drift, pure functions ─────────────────────────────────────
console.log("— drift: left/right/up/down per target");
const drift = await page.evaluate(async () => {
  const { computeScatterDrift, buildCoachPrompt } = await import("./js/coach.js");
  const mk = (labels, ys) => [{ playerIds: ["p"], players: [{ id: "p", scatter: labels.map((l, i) => ({ x: 200, y: ys[i], l })) }] }];
  const out = {};
  // 10 throws each: 5 on the target, 3 on the counter-clockwise neighbour, 2 on the clockwise one
  for (const [t, ccw, cw, refY] of [[20, 5, 1, 102.5], [19, 7, 3, 210 + 107.5 * Math.sin((-90 + 11 * 18) * Math.PI / 180)], [3, 19, 17, 317.5]]) {
    const labels = [...Array(5).fill(`T${t}`), ...Array(3).fill(`T${ccw}`), ...Array(2).fill(`T${cw}`)];
    const ys = labels.map(() => refY);
    out[t] = { d: computeScatterDrift(mk(labels, ys), "p"), prompt: buildCoachPrompt(null, null, mk(labels, ys), "p") };
  }
  // up/down for target 20: 4 clearly above, 2 clearly below the triple, rest in the ring
  const l20 = Array(10).fill("T20");
  out.vert = computeScatterDrift(mk(l20, [60, 60, 60, 60, 102, 102, 102, 102, 150, 150]), "p");
  // target 3 (lower right): vertical is still the screen: refY 317.5
  out.vert3 = computeScatterDrift(mk(Array(10).fill("T3"), [280, 280, 280, 317, 317, 317, 317, 317, 317, 360]), "p");
  const l6 = Array(10).fill("T6");
  out.six = computeScatterDrift(mk(l6, l6.map(() => 210)), "p");
  return out;
});
check(drift.six.leftNeighbor === null && drift.six.rightNeighbor === null && drift.six.leftPct === 0, "target 6 (3 o'clock): neighbours are above/below, no left/right");
for (const [t, ccw, cw] of [[20, 5, 1], [19, 7, 3], [3, 19, 17]]) {
  const d = drift[t].d;
  check(d.topSegment === `T${t}` && d.leftNeighbor === `T${ccw}` && d.rightNeighbor === `T${cw}`, `target ${t}: LEFT = ${ccw}, RIGHT = ${cw} (${d.leftNeighbor}/${d.rightNeighbor})`);
  check(d.leftPct === 30 && d.rightPct === 20, `target ${t}: hits on ${ccw} → left 30 %, on ${cw} → right 20 % (${d.leftPct}/${d.rightPct})`);
  check(drift[t].prompt.includes(`Links-Drift (30% auf T${ccw})`) && drift[t].prompt.includes(`Rechts-Drift (20% auf T${cw})`), `target ${t}: text prompt labels agree`);
  check(drift[t].prompt.includes("Rechtshänder") && drift[t].d.highPct === 0 && drift[t].d.lowPct === 0, `target ${t}: right-hander note, no vertical drift at the ring centre`);
}
check(drift.vert.highPct === 40 && drift.vert.lowPct === 20, `target 20: 4 above → high 40 %, 2 below → low 20 % (${drift.vert.highPct}/${drift.vert.lowPct})`);
check(drift.vert3.highPct === 30 && drift.vert3.lowPct === 10, `target 3: vertical relative to its own triple (${drift.vert3.highPct}/${drift.vert3.lowPct})`);

// ── helpers for the app ──────────────────────────────────────────
await page.evaluate(() => {
  window.__players = [{ id: "pid-b", name: "Sam", stats: { avgPerTurn: 22.2 } }];
  window.dartDB.loadPlayers = async () => window.__players;
  window.dartDB.loadCoachAnalyses = async () => [];
  window.dartDB.saveGame = async () => {};
  window.__loadStats = 0;
});
const startMatch = () => page.evaluate(async () => {
  const { state } = await import("./js/state.js");
  const x01 = await import("./js/x01.js?v=2");
  for (const id of ["winner-overlay", "leg-overlay"]) document.getElementById(id).classList.remove("visible");
  const per = (v) => [structuredClone(v)];
  state.allPlayers = window.__players;
  state.cfg = { mode: "501", startScore: 100, players: ["Sam"], playerIds: ["pid-b"], isBot: [false], botLevel: "none",
    totalSets: 1, setsToWin: 1, setWins: per(0), currentSet: 1, totalLegs: 5, legsToWin: 3, legWins: per(0), currentLeg: 1,
    rounds: 20, healthData: null, currentLegStarter: 0, nextLegStarter: 0, firstLegStarter: 0, context: "casual",
    accumulated: { turnScores: per([]), historicThrows: per([]), checkoutAttempts: per(0), checkoutHits: per(0), checkoutScores: per([]), first9: per(null) },
    legStatsHistory: [] };
  await x01.startX01(0);
});
const play = (...turns) => page.evaluate(async (turns) => {
  const x01 = await import("./js/x01.js?v=2");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  for (const turn of turns) {
    if (turn === "miss") for (let i = 0; i < 3; i++) x01.processX01Hit({ label: "Miss", score: 0, miss: true }, null, null);
    else { x01.processX01Hit({ label: "T20", score: 60 }, null, null); x01.processX01Hit({ label: "D20", score: 40 }, null, null); }
    await sleep(1200);
  }
}, turns);
const clickId = (id) => page.evaluate((id) => document.getElementById(id).click(), id);
const saved = () => page.evaluate(() => (window.__added || []).filter((a) => a.path === "dart_coach_analyses").map((a) => a.data));
async function run(button, output, waitFor) {
  const n = requests.length;
  await clickId(button);
  await page.waitForFunction(({ output, waitFor }) => document.getElementById(output).textContent.includes(waitFor), { output, waitFor }, { timeout: 30000 });
  await page.waitForTimeout(500); // saving happens right after the output
  const c = requests[n]?.messages[0].content;
  return { prompt: typeof c === "string" ? c : c?.[0]?.text, sent: requests.length - n };
}

// ── 2. MATCH chip = all legs ─────────────────────────────────────
console.log("— MATCH chip over 3 legs");
await startMatch();
await play("miss", "out");                 // leg 1: [0,100]
await clickId("btn-next-leg-analysis"); await page.waitForTimeout(500);
await play("out");                         // leg 2: [100]
await clickId("btn-next-leg-analysis"); await page.waitForTimeout(500);
await play("miss", "miss", "out");         // leg 3: [0,0,100] → match won 3:0
await clickId("tab-btn-analysis");
const hist = await page.evaluate(async () => (await import("./js/state.js")).state.cfg.legStatsHistory.map((l) => ({ ts: l.turnScores[0], a: l.finish[0].darts, h: l.finish[0].hits, c: l.finish[0].chances, w: l.finish[0].won })));
check(hist.length === 3 && JSON.stringify(hist.map((l) => l.ts)) === "[[0,100],[100],[0,0,100]]", `3 legs recorded (${JSON.stringify(hist.map((l) => l.ts))})`);
let r = await run("btn-coach-winner", "coach-output-winner", "STUB-ANALYSE");
const matchBlock = r.prompt.split("=== GESAMTES MATCH (alle 3 Legs) ===")[1] || "";
const fc = hist.reduce((a, l) => a + l.c, 0), fw = hist.reduce((a, l) => a + l.w, 0);
const coAtt = hist.reduce((a, l) => a + l.a, 0), coHit = hist.reduce((a, l) => a + l.h, 0);
// hand calculation: turns 0,100,100,0,0,100 → Ø 50, best 100; first 3 turns of leg 3 (0,0,100) → First-9 33.3
check(matchBlock.includes("Sam: Ø 50, Best 100, "), `MATCH block: Ø 50, Best 100 (${matchBlock.split("\n")[1] || "—"})`);
check(matchBlock.includes(`Checkout-Quote ${Math.round(coHit / coAtt * 100)} % (${coHit}/${coAtt}), Finish-Chancen ${fw}/${fc} (${Math.round(fw / fc * 100)} %)`) && coAtt >= 3, `MATCH block: checkouts summed over all legs (${coHit}/${coAtt})`);
check(matchBlock.includes("First-9: 33.3"), "MATCH block: First-9 from the legs with ≥ 3 visits");
check(!r.prompt.includes("=== LETZTE PARTIE ==="), "last-leg-only block is gone for MATCH");
// LEG chip unchanged: leg 3 only
await page.evaluate(() => document.querySelector('#coach-leg-selector [data-leg="2"]').click());
r = await run("btn-coach-winner", "coach-output-winner", "STUB-ANALYSE");
const legBlock = r.prompt.split("=== LETZTE PARTIE ===")[1] || "";
check(legBlock.includes("Sam: Ø 33.3, Best 100,"), `LEG 3 chip: leg figures only (${legBlock.split("\n")[1] || "—"})`);

// ── 3. saving ────────────────────────────────────────────────────
console.log("— saving depends on the request result");
await page.evaluate(() => document.querySelector('#coach-leg-selector [data-leg=""]')?.click());
let n0 = (await saved()).length;
answer = { status: 200, text: "Dein Technikfehler liegt im Ellbogen. Limit erreicht? Nein. Error 404 gibt es nicht." };
r = await run("btn-coach-winner", "coach-output-winner", "Technikfehler");
let s = await saved();
check(s.length === n0 + 1 && s.at(-1).text.includes("Technikfehler") && s.at(-1).text.includes("Limit"), "answer with Technikfehler/Limit/Error in the text is saved");
n0 = s.length;
answer = { status: 500 };
await clickId("btn-coach-winner");
await page.waitForFunction(() => /API Fehler 500/.test(document.getElementById("coach-output-winner").textContent), null, { timeout: 30000 });
await page.waitForTimeout(500);
check((await saved()).length === n0, "failed request (HTTP 500): error shown, nothing saved");
answer = { status: 200, text: "" };
await clickId("btn-coach-winner");
await page.waitForTimeout(1500);
check((await saved()).length === n0, "empty answer: nothing saved");
// leg overlay + analyse tab use the same signal
answer = { status: 200, text: "Technikfehler im Limit" };
await page.evaluate(() => document.getElementById("winner-overlay").classList.remove("visible"));
await startMatch();
await play("out");
await clickId("tab-btn-leg-analysis");
await run("btn-coach-leg", "coach-output-leg", "Technikfehler");
check((await saved()).length === n0 + 1, "leg overlay: answer with Technikfehler/Limit saved");
n0 = (await saved()).length;
answer = { status: 500 };
await clickId("btn-coach-leg");
await page.waitForFunction(() => /API Fehler 500/.test(document.getElementById("coach-output-leg").textContent), null, { timeout: 30000 });
await page.waitForTimeout(500);
check((await saved()).length === n0, "leg overlay: failed request not saved");

// ── 4. trend/drift data without the statistics tab ───────────────
console.log("— coach loads trend data on demand");
answer = { status: 200, text: "STUB-ANALYSE" };
await page.evaluate(async () => {
  const { setAllGamesCache } = await import("./js/stats.js");
  setAllGamesCache([]); // the statistics tab was never opened
  const sc = ["T20", "T20", "T20", "T20", "T5", "T5"].map((l, i) => ({ x: 200, y: 102, l }));
  const games = [];
  for (let k = 0; k < 6; k++) games.push({ ts: 1000 - k, mode: "501", playerIds: ["pid-b"], players: [{ id: "pid-b", avg3: k < 5 ? 60 : 40, darts: 30, scatter: sc }] });
  window.dartDB.loadStats = async () => { window.__loadStats++; return games; };
  document.getElementById("winner-overlay").classList.remove("visible");
  document.getElementById("leg-overlay").classList.remove("visible");
});
await clickId("btn-next-leg-analysis").catch(() => {});
await page.evaluate(() => document.querySelector('[data-sub="analyse"]').click());
await page.waitForSelector('#analyse-player-bar button[data-pid="pid-b"]', { state: "attached" });
await page.evaluate(() => { document.querySelector('#analyse-player-bar button[data-pid="pid-b"]').click(); const b = document.getElementById("btn-coach-analyse-tab"); b.disabled = false; });
r = await run("btn-coach-analyse-tab", "coach-output-analyse-tab", "STUB-ANALYSE");
check(r.prompt.includes("=== TREND (letzte 5 vs. vorherige 5 Spiele) ===") && r.prompt.includes("=== TREFFERBILD-ANALYSE"), "analyse tab: prompt has trend + drift data");
check(r.prompt.includes("Links-Drift (33% auf T5)"), "analyse tab: drift left of T20 = 5 (33 %)");
check(await page.evaluate(() => window.__loadStats) >= 1, `loader used (${await page.evaluate(() => window.__loadStats)} call)`);

check(!pageErrors.length, `no page errors ${pageErrors.join(" | ")}`);
await browser.close();
if (failures.length) { console.error(`\n${failures.length} failed:\n  ` + failures.join("\n  ")); process.exit(1); }
console.log("\ncoach-fixes: all passed");
