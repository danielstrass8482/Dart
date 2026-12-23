/**
 * checkout-quote.test.mjs — checkout quote as in PDC statistics (hits ÷ darts at
 * a double) and finish chances (js/checkoutStats.js).
 *
 * A) Counting through the real input paths (board/camera processX01Hit, voice
 *    handleVoiceHit, bouncer, online throw, bot turn), incl. bust, Bull on 50 and
 *    the real Undo button (within a visit, across visits, after a bust).
 * B) A best-of-3 match: saved docs == leg overlay == match overlay (TOTAL + LEG
 *    chips) == leg table == stats tab == player stats == coach prompt.
 * C) Old docs without the fields: excluded with a visible hint, never estimated;
 *    trend "Checkout %" uses the new definition only.
 *
 * Usage: npm test -- --only=checkout-quote [--browser=webkit]   (SHOTS=<dir> for screenshots)
 */
import { chromium, webkit } from "playwright";
import { firebaseStubs } from "./fixtures/firebase-stubs.mjs";

const WEBKIT = process.env.BROWSER === "webkit";
const BASE = process.env.BASE || "http://localhost:8973";
const SHOTS = process.env.SHOTS || "";
const STUBS = firebaseStubs("https://stub-storage.test/");
const failures = [];
const check = (cond, msg) => { if (!cond) { failures.push(msg); console.log("  FAIL", msg); } else console.log("  ok ", msg); };
const eq = (a, b, msg) => { const ok = JSON.stringify(a) === JSON.stringify(b); check(ok, `${msg}${ok ? "" : ` — got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`}`); };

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
// The app's turn/announcement delays run 8× faster (order unchanged); the test itself sleeps in real time.
await ctx.addInitScript(() => {
  const real = window.setTimeout.bind(window);
  window.__realTimeout = real;
  window.setTimeout = (f, ms = 0, ...a) => real(f, ms >= 300 ? ms / 8 : ms, ...a);
 window.__stubUser = { uid: "owner", isAnonymous: true, providerData: [] }; localStorage.setItem("dart_lang", "de"); });
const page = await ctx.newPage();
const pageErrors = [];
page.on("pageerror", (e) => { pageErrors.push(e.message); console.log("  pageerror:", e.message); });
await page.goto(`${BASE}/index.html`, { waitUntil: "load" });
await page.evaluate(() => window.splashPromise);
await page.waitForFunction(() => !!window.dartDB);
await page.evaluate(() => document.querySelectorAll("#onboarding-overlay,.onboarding-overlay").forEach((e) => e.remove()));

await page.evaluate(async () => {
  const { state } = await import("./js/state.js");
  const x01 = await import("./js/x01.js?v=2");
  const speech = await import("./js/speech.js");
  const mp = await import("./js/multiplayer.js");
  const sleep = (ms) => new Promise((r) => window.__realTimeout(r, ms));
  const parse = (l) => l === "M" ? { label: "Miss", score: 0, miss: true } : l === "Bull" ? { label: "Bull", score: 50 } : l === "Bull 25" ? { label: l, score: 25 }
    : { label: l, score: l[0] === "T" ? 3 * l.slice(1) : l[0] === "D" ? 2 * l.slice(1) : +l };
  window.__sleep = sleep;
  window.__start = async (start, { bot = false, legs = 1 } = {}) => {
    for (const id of ["winner-overlay", "leg-overlay", "set-overlay"]) document.getElementById(id).classList.remove("visible");
    document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
    document.getElementById("x01").classList.add("active");
    window.__saved = window.__saved || [];
    window.dartDB.saveGame = async (d) => { window.__saved.push(JSON.parse(JSON.stringify(d))); };
    const per = (v) => [structuredClone(v), structuredClone(v)];
    state.cfg = { mode: "501", startScore: start, players: ["Dani", "Matze"], playerIds: ["pid-d", "pid-m"], isBot: [false, bot], botLevel: "pro", botPersonality: "methodisch",
      totalSets: 1, setsToWin: 1, setWins: per(0), currentSet: 1, totalLegs: legs, legsToWin: Math.ceil(legs / 2), legWins: per(0), currentLeg: 1,
      rounds: 20, healthData: null, currentLegStarter: 0, nextLegStarter: 0, firstLegStarter: 0, context: "casual",
      accumulated: { turnScores: per([]), historicThrows: per([]), checkoutAttempts: per(0), checkoutHits: per(0), checkoutScores: per([]), first9: per(null) },
      legStatsHistory: [] };
    await x01.startX01(0);
  };
  // via: "board" (= camera OK, both call processX01Hit) | "voice" | "remote"; "B" = bouncer button
  window.__throw = async (labels, via = "board") => {
    const x = state.x01, cur = x.current, turns = x.turnDarts[cur].length;
    for (const l of labels) {
      if (l === "B") document.getElementById("lp-bouncer").click();
      else if (via === "voice") speech.handleVoiceHit(parse(l));
      else if (via === "remote") mp.applyRemoteThrow(parse(l));
      else x01.processX01Hit(parse(l), 210, 210);
      await sleep(10);
    }
    if (labels.length === 3 || x.bust) { // wait until the turn has ended
      for (let i = 0; i < 400 && x.winner == null && x.turnDarts[cur].length === turns; i++) await sleep(15);
    }
  };
  window.__undo = async () => { document.getElementById("x01-undo").click(); await sleep(20); };
  window.__fin = (i) => { const f = x01.legFinish(i); return [f.darts, f.hits, f.chances, f.won]; };
  window.__fields = (i) => x01.legFinish(i).fields;
});

// ── A) counting ──────────────────────────────────────────────────
console.log("A) counting");
/** Runs visits for player 1 (online throws: player 2, the remote one; the other player throws 3 misses in between) → [darts at double, hits, chances, won] + per-double fields. */
const play = (start, visits, via = "board") => page.evaluate(async ({ start, visits, via }) => {
  await window.__start(start);
  const me = via === "remote" ? 1 : 0;
  for (let i = 0; i < visits.length; i++) {
    if (i || me) await window.__throw(["M", "M", "M"]);
    await window.__throw(visits[i], via);
  }
  return { f: window.__fin(me), fields: window.__fields(me) };
}, { start, visits, via });

const CASES = [
  // [name, start, visits, [darts at double, hits, chances, won], fields]
  ["rest 32: three misses at D16", 32, [["M", "M", "M"]], [3, 0, 1, 0], { D16: { att: 3, hit: 0 } }],
  ["rest 50: Bull missed twice, then hit", 50, [["M", "M", "Bull"]], [3, 1, 1, 1], { Bull: { att: 3, hit: 1 } }],
  ["rest 33: not at a double", 33, [["M", "M", "M"]], [0, 0, 1, 0], {}],
  ["rest 33: 1 → 32 → D16", 33, [["1", "D16"]], [1, 1, 1, 1], { D16: { att: 1, hit: 1 } }],
  ["bust on the double still counts", 32, [["M", "20", "20"], ["M", "D16"]], [5, 1, 2, 1], { D16: { att: 4, hit: 1 }, D6: { att: 1, hit: 0 } }],
  ["checkout on the 2nd dart", 40, [["M", "D20"]], [2, 1, 1, 1], { D20: { att: 2, hit: 1 } }],
  ["169 is no finish chance, 100 is", 169, [["T20", "9", "M"], ["T20", "D20"]], [1, 1, 1, 1], { D20: { att: 1, hit: 1 } }],
  ["100 not finished", 100, [["20", "20", "20"]], [0, 0, 1, 0], {}],
  ["42/46/48: no dart at a double", 48, [["M", "M", "M"]], [0, 0, 1, 0], {}],
  ["bouncer at a double counts", 32, [["B", "D16"]], [2, 1, 1, 1], { D16: { att: 2, hit: 1 } }],
  ["171+: neither", 180, [["M", "M", "M"]], [0, 0, 0, 0], {}],
];
for (const [name, start, visits, want, fields] of CASES) {
  const r = await play(start, visits);
  eq(r.f, want, `${name}: darts/hits/chances/won`);
  eq(r.fields, fields, `${name}: per double`);
}
for (const via of ["voice", "remote"]) {
  const visits = [["M", "8", "M"], ["M", "D12", ...(via === "remote" ? ["M"] : [])]]; // 32: D16 twice (Miss, 8), D12 once; then D12 twice
  eq((await play(32, visits, via)).f, [5, 1, 2, 1], `${via} input counts like the board`);
}
eq((await play(32, [["M", "8", "M"], ["M", "D12"]])).f, [5, 1, 2, 1], "same script on the board");

const undo = await page.evaluate(async () => {
  const out = {};
  await window.__start(32);
  await window.__throw(["M"]); out.one = window.__fin(0);
  await window.__undo(); out.back = window.__fin(0);
  await window.__throw(["M", "M", "M"]); out.visit = window.__fin(0);
  await window.__undo(); await window.__undo(); out.acrossVisit = window.__fin(0); // turn end + 3rd dart taken back
  await window.__throw(["M"]); await window.__sleep(250); out.again = window.__fin(0);
  await window.__throw(["20", "20"]); out.bust = window.__fin(1); // Matze 32: 20 → 12 → bust
  await window.__undo(); await window.__undo(); out.bustUndone = window.__fin(1);
  return out;
});
eq(undo, { one: [1, 0, 1, 0], back: [0, 0, 0, 0], visit: [3, 0, 1, 0], acrossVisit: [2, 0, 1, 0], again: [3, 0, 1, 0], bust: [2, 0, 1, 0], bustUndone: [1, 0, 1, 0] }, "Undo takes back all counters (dart, visit, bust)");

const bot = await page.evaluate(async () => {
  const { visitFinish } = await import("./js/checkoutStats.js");
  const { state } = await import("./js/state.js");
  await window.__start(32, { bot: true });
  const x = state.x01;
  await window.__throw(["M", "M", "M"]);
  for (let i = 0; i < 160 && x.winner == null && !x.turnDarts[1].length; i++) await window.__sleep(50);
  const f = visitFinish(32, x.allThrows[1]); // the bot's darts of its single visit
  return { got: window.__fin(1), want: [f.darts, f.hits, f.chances, f.won] };
});
eq(bot.got, bot.want, `bot visit counted (${bot.got})`);
check(bot.got[0] >= 1 && bot.got[2] === 1, "bot: ≥ 1 dart at a double, 1 finish chance");

// ── B) one match, every view ─────────────────────────────────────
console.log("B) match: identical values everywhere");
// Start 100. L1 Dani: 20 20 20 | M, D20 → 2 darts, 1 hit, 2 chances, 1 won. Matze: M M M → 0/0, 0/1.
// L2 (Matze starts) Matze: 20 20 20 | M M M | D20 → 4 darts, 1 hit, 3 chances. Dani: T20 M M | M M M → 5 darts, 0 hits, 2 chances.
// L3 (Dani starts) Dani: T20, 20 (at 40 = a dart at D20), D10 → 2/1, 1/1. Matze: nothing thrown.
// Dani total: 9 darts, 2 hits = 22 %, 5 chances, 2 won = 40 %. Matze: 4 darts, 1 hit = 25 %, 4 chances, 1 won = 25 %.
await page.evaluate(async () => {
  const { state } = await import("./js/state.js");
  const players = [{ id: "pid-d", name: "Dani", stats: {} }, { id: "pid-m", name: "Matze", stats: {} }];
  state.allPlayers = players;
  window.dartDB.loadPlayers = async () => players;
  window.dartDB.loadStats = async () => structuredClone([...(window.__saved || [])].reverse());
  window.dartDB.loadCoopGames = async () => [];
  window.dartDB.loadCoachAnalyses = async () => [];
  window.__pstats = {};
  window.dartDB.updatePlayerStats = async (id, s) => { window.__pstats[id] = structuredClone(s); players.find((p) => p.id === id).stats = s; };
  window.__saved = [];
});
const overlay = (sel) => page.evaluate((sel) => ({
  co: [...document.querySelectorAll(`${sel} [data-co-quote]`)].map((e) => e.textContent), fc: [...document.querySelectorAll(`${sel} [data-finish-chances]`)].map((e) => e.textContent),
}), sel);
const next = () => page.evaluate(async () => { document.getElementById("btn-next-leg").click(); await window.__sleep(400); });
await page.evaluate(async () => {
  await window.__start(100, { legs: 3 });
  await window.__throw(["20", "20", "20"]); await window.__throw(["M", "M", "M"]); await window.__throw(["M", "D20"]);
  await window.__sleep(200);
});
const L1 = { co: ["50 % (1/2)", "— (0/0)"], fc: ["1/2 (50 %)", "0/1 (0 %)"] };
eq(await overlay("#leg-stats-summary"), L1, "leg overlay LEG 1");
await next();
await page.evaluate(async () => {
  await window.__throw(["20", "20", "20"]); await window.__throw(["T20", "M", "M"]); await window.__throw(["M", "M", "M"]);
  await window.__throw(["M", "M", "M"]); await window.__throw(["D20"]); await window.__sleep(200);
});
const L2 = { co: ["0 % (0/5)", "25 % (1/4)"], fc: ["0/2 (0 %)", "1/3 (33 %)"] };
eq(await overlay("#leg-stats-summary"), L2, "leg overlay LEG 2");
await next();
await page.evaluate(async () => { await window.__throw(["T20", "20", "D10"]); await window.__sleep(400); });
const TOTAL = { co: ["22 % (2/9)", "25 % (1/4)"], fc: ["2/5 (40 %)", "1/4 (25 %)"] };
eq(await overlay("#winner-summary"), TOTAL, "match overlay TOTAL");
if (SHOTS) await page.screenshot({ path: `${SHOTS}/co-overlay-${WEBKIT ? "webkit" : "chromium"}.png` });
const chip = (n) => page.evaluate((n) => document.querySelectorAll("#winner-leg-selector .winner-leg-chip")[n].click(), n);
await chip(1); eq(await overlay("#winner-summary"), L1, "chip LEG 1 == leg overlay");
await chip(2); eq(await overlay("#winner-summary"), L2, "chip LEG 2 == leg overlay");
await chip(3); eq(await overlay("#winner-summary"), { co: ["50 % (1/2)"], fc: ["1/1 (100 %)"] }, "chip LEG 3 (Matze never threw)");

const saved = await page.evaluate(() => window.__saved);
eq(saved.map((g) => g.players.map((p) => [p.dartsAtDouble, p.checkoutHits, p.finishChances, p.finishChancesWon])),
  [[[2, 1, 2, 1], [0, 0, 1, 0]], [[5, 0, 2, 0], [4, 1, 3, 1]], [[2, 1, 1, 1], [0, 0, 0, 0]]], "saved docs: new fields");
check(saved.every((g) => g.players.every((p) => Object.values(p.doubleStats).reduce((a, v) => a + v.att, 0) === p.dartsAtDouble)), "saved docs: doubleStats sums up to dartsAtDouble");
eq(saved.map((g) => g.players.map((p) => [p.checkoutAtt, p.checkoutHit])), [[[2, 1], [1, 0]], [[2, 0], [3, 1]], [[1, 1], [0, 0]]], "saved docs: legacy checkoutAtt/checkoutHit unchanged (visits)");

const cells = (sel) => page.evaluate((sel) => [...document.querySelectorAll(`${sel} tbody tr`)].map((tr) => [...tr.querySelectorAll(".lt-co,.lt-fin")].map((e) => e.textContent.replace(/^\d+ · /, ""))), sel);
const TABLE = [[L1.co[0], L1.fc[0], L1.co[1], L1.fc[1]], [L2.co[0], L2.fc[0], L2.co[1], L2.fc[1]], ["50 % (1/2)", "1/1 (100 %)", "— (0/0)", "0/0"]];
await page.evaluate(() => document.querySelector(".winner-leg-table-btn").click());
eq(await cells("#winner-summary"), TABLE, "overlay leg table == overlays");

const ps = await page.evaluate(() => window.__pstats);
eq(["pid-d", "pid-m"].map((id) => [ps[id]?.dartsAtDouble, ps[id]?.checkoutHits, ps[id]?.finishChances, ps[id]?.finishChancesWon]), [[9, 2, 5, 2], [4, 1, 4, 1]], "player stats");

const prompt = await page.evaluate(async (lang) => {
  const { buildCoachPrompt, matchTotalsForPlayer } = await import("./js/coach.js");
  const { state } = await import("./js/state.js");
  const m = matchTotalsForPlayer(state.cfg.legStatsHistory, 0);
  return buildCoachPrompt(window.__pstats["pid-d"], { mode: "501", rounds: 3, players: [{ name: "Dani", id: "pid-d", x01Idx: 0, avg3: m.avg3, best3: m.best3, finish: m.finish, matchLegs: 3, winner: true }] }, [...window.__saved].reverse(), "pid-d", null);
});
check(prompt.split("Checkout-Quote: 22 % (2/9)").length === 2 && prompt.includes("Finish-Chancen: 2/5 (40 %)"), "coach prompt: overall figures");
check(prompt.includes("Checkout-Quote 22 % (2/9), Finish-Chancen 2/5 (40 %)"), "coach prompt: match figures");
check(/Checkout-Quote = erfolgreiche Checkouts ÷ Darts aufs Doppel/.test(prompt) && /Finish-Chancen = Aufnahmen/.test(prompt) && /nicht verwechseln/.test(prompt), "coach prompt: both definitions");

const renderStats = (pid) => page.evaluate(async (pid) => {
  for (const id of ["winner-overlay", "leg-overlay"]) document.getElementById(id).classList.remove("visible");
  document.querySelectorAll(".screen").forEach((s) => s.classList.toggle("active", s.id === "setup"));
  const st = await import("./js/stats.js");
  document.querySelectorAll(".home-tab").forEach((b) => b.dataset.tab === "statistiken" && b.click());
  await window.__sleep(200);
  st.setStatsSelectedPlayer(pid); st.setStatsRange("all"); st.setStatsContext("all");
  await st.loadAndRenderStats();
  await window.__sleep(250);
  const card = (k) => { const e = document.querySelector(`[data-kpi="${k}"].stat-card`); return [e.dataset.v, e.querySelector(".s-value").textContent, e.querySelector(".s-sub").textContent]; };
  return { co: card("checkout"), fc: card("finish-chances"), note: document.querySelector("[data-co-note]")?.textContent || "", missing: document.querySelector("[data-co-missing]")?.textContent || "",
    cmp: [...document.querySelectorAll(".history-row")].filter((r) => r.querySelector(".co-cell")).map((r) => [...r.querySelectorAll(".co-cell")].map((c) => c.dataset.coQuote || c.dataset.finishChances)),
    old: !!document.querySelector("[data-doubles-old]"), html: document.getElementById("setup").textContent };
}, pid);
let s = await renderStats("pid-d");
eq([s.co, s.fc], [["22 % (2/9)", "22 %", "(2/9) Treffer/Darts aufs Doppel"], ["2/5 (40 %)", "2/5", "(40 %) ausgemacht/Aufnahmen im Finish"]], "stats tab Dani");
check(/Checkouts ÷ Darts aufs Doppel/.test(s.note) && s.missing === "", "stats tab: definition shown, no old-leg hint");
await page.evaluate(() => document.querySelector("#leg-stats .lt-match-btn").click());
eq(await cells("#leg-stats"), TABLE, "stats leg table == overlay leg table");
s = await renderStats(null);
eq(s.cmp, [[TOTAL.co[0], TOTAL.fc[0]], [TOTAL.co[1], TOTAL.fc[1]]], "player comparison");
eq([s.co[0], s.fc[0]], ["23 % (3/13)", "3/9 (33 %)"], "stats tab, all players");
if (SHOTS) for (const [n, w] of [["ipad", 1180], ["phone", 390]]) {
  await page.setViewportSize({ width: w, height: 2600 }); await page.waitForTimeout(200);
  await page.screenshot({ path: `${SHOTS}/co-stats-${n}-${WEBKIT ? "webkit" : "chromium"}.png` });
}
await page.setViewportSize({ width: 1180, height: 820 });

// ── C) old docs ──────────────────────────────────────────────────
console.log("C) old docs");
const oldDoc = (i) => ({ ts: Date.UTC(2026, 11, 1) + i * 1000, mode: "501", rounds: 9, playerIds: ["pid-d"], winner: "Dani", winnerId: "pid-d", context: "casual",
  players: [{ id: "pid-d", name: "Dani", avg3: 40, best3: 80, darts: 27, scatter: [], first9: null, winner: true, checkoutAtt: 8, checkoutHit: 1, doubleStats: { D16: { att: 4, hit: 1 } } }] });
await page.evaluate((old) => { window.__new = window.__saved; window.__saved = [...old, ...window.__new]; }, [oldDoc(0), oldDoc(1)]);
s = await renderStats("pid-d");
eq([s.co[0], s.fc[0]], ["22 % (2/9)", "2/5 (40 %)"], "old legs do not change the quote");
check(/ab 23\.12\.2026: 3 von 5 Legs/.test(s.missing), `hint names the counted legs (${s.missing})`);
const trend = await page.evaluate(async () => {
  const texts = []; const orig = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function (t, ...a) { texts.push(String(t)); return orig.call(this, t, ...a); };
  document.querySelector('.chart-kpi-btn[data-kpi="co"]').click();
  const last = texts.at(-1); texts.length = 0;
  document.querySelector('.chart-mode-btn[data-mode="tage"]').click();
  const day = texts.at(-1);
  CanvasRenderingContext2D.prototype.fillText = orig;
  return { last, day, hint: document.getElementById("chart-min-hint").style.display };
});
eq(trend, { last: "50", day: "22", hint: "none" }, "trend: last leg 50 (1/2), day = 2/9 pooled = 22 (not the mean of the legs)");
await page.evaluate(() => { window.__saved = window.__saved.slice(0, 2); });
s = await renderStats("pid-d");
eq([s.co.slice(0, 2), s.fc.slice(0, 2)], [["—", "—"], ["—", "—"]], "only old legs: no quote (—), nothing estimated");
check(/0 von 2 Legs/.test(s.missing) && s.old, "only old legs: hint, no per-double table from incomplete data");
const only = await page.evaluate(async () => {
  document.querySelector('.chart-kpi-btn[data-kpi="co"]').click();
  const hint = document.getElementById("chart-min-hint");
  const { buildCoachPrompt } = await import("./js/coach.js");
  const p = buildCoachPrompt({ games: 2, wins: 2, checkoutPct: 13 }, null, [...window.__saved, ...window.__saved, ...window.__saved], "pid-d", null);
  return { hint: hint.style.display !== "none" && hint.textContent, p };
});
check(/erst ab 23\.12\.2026/.test(only.hint), "only old legs: trend shows a hint");
check(only.p.includes("Checkout-Quote: —\n") && !/13 ?%|1\/8|D16/.test(only.p), "only old legs: coach gets no checkout figure");

check(!pageErrors.length, `no page errors (${pageErrors.join(" | ")})`);
await browser.close();
if (failures.length) { console.log(`FAILED (${failures.length})\n` + failures.join("\n")); process.exit(1); }
console.log("checkout-quote: all assertions passed");
