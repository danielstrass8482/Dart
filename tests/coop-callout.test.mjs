/**
 * coop-callout.test.mjs — co-op shares one rest, so the checkout call-out is
 * "requires <rest> · path" without "Player N", once per shared rest.
 *
 *   1. Co-op 80–82, 2 players: start "requires 80" (no el_player_*); next
 *      player up on the unchanged rest → nothing; rest changes → call-out
 *      again; bust → "Bust!" only; next value starts fresh.
 *   2. Co-op: next player up while the call-out for the same rest is still
 *      playing → not queued a second time.
 *   3. X01 301, 2 players: still "Player 1 …" / "Player 2 …".
 *
 * Audio playback is stubbed like in player-callout.test.mjs (element engine,
 * every played clip mapped back to its key).
 *
 * Usage: npm test -- --only=coop-callout
 */
import { chromium, webkit } from "playwright";

const BROWSER = process.env.BROWSER === "webkit" ? "webkit" : "chromium";
const BASE = process.env.BASE || "http://localhost:8973";
const failures = [];
const check = (c, m) => { if (!c) { failures.push(m); console.log("  FAIL", m); } else console.log("  ok  ", m); };

function cfgFor(mode, players, extra = {}) {
  return {
    mode, startScore: 301, ...extra,
    players, playerIds: players.map(() => null), isBot: players.map(() => false),
    totalSets: 1, setsToWin: 1, setWins: players.map(() => 0), currentSet: 1,
    totalLegs: 1, legsToWin: 1, legWins: players.map(() => 0), currentLeg: 1,
    rounds: 20, currentLegStarter: 0, nextLegStarter: 0, firstLegStarter: 0, context: "casual",
    accumulated: { turnScores: players.map(() => []), historicThrows: players.map(() => []), checkoutAttempts: players.map(() => 0),
      checkoutHits: players.map(() => 0), checkoutScores: players.map(() => []), first9: players.map(() => null) },
    legStatsHistory: [],
  };
}

async function openApp(browser, clipMs = 15) {
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, serviceWorkers: "block" });
  const page = await ctx.newPage();
  await page.route(/recaptcha/, (r) => r.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
  const errors = [];
  page.on("pageerror", (e) => { if (!/due to access control checks|^no recaptcha$/.test(e.message)) errors.push(e.message); });
  await page.addInitScript((clipMs) => {
    localStorage.setItem("dart_onboarding_done", "true"); localStorage.setItem("dart_lang", "de");
    localStorage.setItem("dart_audio_engine", "element");
    const blobKey = new WeakMap(), urlKey = {};
    window.__played = [];
    const of = window.fetch.bind(window);
    window.fetch = async (...a) => {
      const r = await of(...a);
      const m = String(a[0]?.url || a[0]).match(/(?:^|\/)assets\/voice\/[^/]+\/([^/?]+)\.mp3/);
      if (m) { const ob = r.blob.bind(r); r.blob = async () => { const b = await ob(); blobKey.set(b, m[1]); return b; }; }
      return r;
    };
    const oc = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (b) => { const u = oc(b); if (blobKey.has(b)) urlKey[u] = blobKey.get(b); return u; };
    window.Audio = class {
      constructor(u) { this.src = u; }
      play() { window.__played.push(urlKey[this.src] || this.src); setTimeout(() => this.onended?.(), clipMs); return Promise.resolve(); }
      pause() {}
    };
  }, clipMs);
  await page.goto(`${BASE}/index.html`, { waitUntil: "load" });
  await page.evaluate(() => window.splashPromise);
  await page.waitForTimeout(800);
  await page.evaluate(async () => {
    window.dartDB = { saveGame: async () => {}, saveCoopGame: async () => {}, loadStats: async () => [], loadCoopGames: async () => [], loadPlayers: async () => [] };
    window.__x01 = await import("./js/x01.js?v=2");
    window.__state = (await import("./js/state.js")).state;
  });
  return { ctx, page, errors };
}

const start = (page, cfg) => page.evaluate(async (cfg) => { window.__state.cfg = cfg; window.__state.allPlayers = []; await window.__x01.startX01(0); }, cfg);
/** Three darts of one visit; each [label, score], null = miss. */
const visit = (page, darts) => page.evaluate((darts) => {
  for (const d of darts) window.__x01.processX01Hit(d ? { label: d[0], score: d[1] } : { label: "Miss", score: 0, miss: true }, null, null);
}, darts);
const MISS3 = [null, null, null];
/** Waits until the queue is idle for 3.5 s and returns the clips played since the last call. */
async function heard(page) {
  await page.waitForTimeout(500);
  let since = Date.now();
  const end = since + 30000;
  while (Date.now() < end) {
    if (!(await page.evaluate(() => window.__dtAudioIdle()))) since = Date.now();
    if (Date.now() - since >= 3500) break;
    await page.waitForTimeout(200);
  }
  return page.evaluate(() => window.__played.splice(0).join(" "));
}
const callout = /el_player_|el_requires|el_num_|el_co_/;

async function testCoop(browser) {
  console.log(`[${BROWSER}] 1. co-op 80–82, 2 players`);
  const { ctx, page, errors } = await openApp(browser);
  await start(page, cfgFor("Coop", ["Anna", "Ben"], { coop: { from: 80, to: 82 } }));
  let k = await heard(page);
  check(/(^| )el_requires el_num_80 el_co_80$/.test(k) && !/el_player_/.test(k), `start: "requires 80" + path, no player (${k})`);
  await visit(page, MISS3);
  k = await heard(page);
  check(!callout.test(k) && k.includes("el_no_score"), `P2 up, rest unchanged → only "No Score!" (${k})`);
  await visit(page, MISS3);
  k = await heard(page);
  check(!callout.test(k), `P1 up again, rest unchanged → nothing more (${k})`);
  await visit(page, [["20", 20], null, null]);                       // P1: 80 → 60
  k = await heard(page);
  check(k.includes("el_requires el_num_60 el_co_60") && !/el_player_/.test(k), `rest changed → "requires 60" + path (${k})`);
  await visit(page, [["20", 20], ["T20", 60]]);                      // P2: 40, then over → bust
  k = await heard(page);
  check(k.includes("el_bust") && !callout.test(k), `bust, rest unchanged → only "Bust!" (${k})`);
  await visit(page, [["D20", 40], ["D10", 20]]);                      // P1 checks out → 81
  k = await heard(page);
  check(k.includes("el_requires el_num_81 el_co_81") && !/el_player_/.test(k), `next value → "requires 81" + path (${k})`);
  check(!errors.length, `no page errors ${errors.join(" | ")}`);
  await ctx.close();
}

async function testCoopPending(browser) {
  console.log(`[${BROWSER}] 2. co-op, next player up while the call-out is still playing`);
  const { ctx, page, errors } = await openApp(browser, 2000);
  await start(page, cfgFor("Coop", ["Anna", "Ben"], { coop: { from: 80, to: 82 } }));
  await page.waitForFunction(() => window.__played.includes("el_requires"), null, { timeout: 15000 });
  await visit(page, MISS3);                                           // P2 is scheduled mid-sentence
  const k = await heard(page);
  check(k.split(" ").filter((x) => x === "el_requires").length === 1, `said exactly once (${k})`);
  check(!errors.length, `no page errors ${errors.join(" | ")}`);
  await ctx.close();
}

async function testX01(browser) {
  console.log(`[${BROWSER}] 3. X01 301, 2 players unchanged`);
  const { ctx, page, errors } = await openApp(browser);
  await start(page, cfgFor("301", ["Anna", "Ben"]));
  await heard(page);                                                  // "Game on"
  const T = [["T20", 60], ["T20", 60], ["T20", 60]];
  await visit(page, T); await heard(page);
  await visit(page, T);
  let k = await heard(page);
  check(k.includes("el_player_1 el_requires el_num_121 el_co_121"), `"Player 1 requires 121" (${k})`);
  await visit(page, MISS3);
  k = await heard(page);
  check(k.includes("el_player_2 el_requires el_num_121 el_co_121"), `"Player 2 requires 121" (${k})`);
  check(!errors.length, `no page errors ${errors.join(" | ")}`);
  await ctx.close();
}

const browser = await (BROWSER === "webkit" ? webkit : chromium).launch();
try { await testCoop(browser); await testCoopPending(browser); await testX01(browser); } finally { await browser.close(); }
if (failures.length) { console.error(`\nFAILED [${BROWSER}]:\n - ` + failures.join("\n - ")); process.exit(1); }
console.log(`\ncoop-callout [${BROWSER}]: all assertions passed (${BASE})`);
