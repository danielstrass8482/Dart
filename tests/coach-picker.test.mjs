/**
 * coach-picker.test.mjs — which player does the coach analyse in multiplayer?
 *
 * Real app, real X01 legs: 2 humans with the SAME name + 1 bot. Checks for the
 * leg overlay, the match overlay (text + video) and Cricket that the highlighted
 * picker button, the analysis request, the saved history entry, the loaded
 * history and the drift/stats data all belong to the same player id.
 *
 * Strictly offline: Firebase SDK stubbed, the coach Function answered by the
 * test (no Claude call).
 *
 * Usage: npm test -- --only=coach-picker
 */
import { chromium as _chromium, webkit } from "playwright";
import { firebaseStubs } from "./fixtures/firebase-stubs.mjs";
const WEBKIT = process.env.BROWSER === "webkit";

const BASE = process.env.BASE || "http://localhost:8973";
const STUBS = firebaseStubs("https://stub-storage.test/");
const CLIP = WEBKIT ? "tests/fixtures/video-320x240.mp4" : "tests/fixtures/video-640x360.webm";
const failures = [];
const check = (cond, msg) => { if (!cond) { failures.push(msg); console.log("  FAIL", msg); } else console.log("  ok ", msg); };

const requests = [];       // coach request bodies
let gate = null;           // set → the Function answers only once it resolves
const holdCoach = () => { let open; gate = new Promise((r) => (open = r)); return () => { gate = null; open(); }; };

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
  if (gate) await gate;
  r.fulfill({ headers: cors, contentType: "application/json", body: JSON.stringify({ content: [{ type: "text", text: `STUB-ANALYSE ${requests.length}` }] }) });
});

await ctx.exposeBinding("__backend", () => ({}));
await ctx.addInitScript(() => { window.__stubUser = { uid: "owner", isAnonymous: true, providerData: [] }; localStorage.setItem("dart_lang", "de"); });
const page = await ctx.newPage();
const pageErrors = [];
page.on("pageerror", (e) => { pageErrors.push(e.message); console.log("  pageerror:", e.message); });
await page.goto(`${BASE}/index.html`, { waitUntil: "load" });
await page.evaluate(() => window.splashPromise);
await page.waitForFunction(() => !!window.dartDB && !!window._buildCoachPlayerSelector);

// Two profiles "Sam" with clearly different games: A averages 33 and only hits
// 20; B averages 77 and drifts into a neighbouring segment.
await page.evaluate(async () => {
  const { setAllGamesCache } = await import("./js/stats.js");
  const scatter = (side) => ["20", "20", "20", "20", side, side].map((l, i) => ({ x: 265 + i, y: 150, l, v: 2 }));
  const games = [];
  for (let n = 0; n < 6; n++) {
    games.push({ ts: 1000 - n, mode: "501", playerIds: ["pid-a"], players: [{ id: "pid-a", avg3: 33, scatter: scatter("20") }] });
    games.push({ ts: 1000 - n, mode: "501", playerIds: ["pid-b"], players: [{ id: "pid-b", avg3: 77, scatter: scatter("5") }] });
  }
  setAllGamesCache(games);
  window.dartDB.loadStats = async () => games; // coach reloads trend data on demand
  window.__history = [];
  window.__players = [{ id: "pid-a", name: "Sam", stats: { avgPerTurn: 11.1 } }, { id: "pid-b", name: "Sam", stats: { avgPerTurn: 22.2 } }];
  window.dartDB.loadPlayers = async () => window.__players;
  window.dartDB.loadCoachAnalyses = async (pid) => { window.__history.push(pid); return pid ? [{ ts: 1, text: `history of ${pid}` }] : []; };
  window.dartDB.saveGame = async () => {};
});

const startMatch = (players, playerIds, isBot) => page.evaluate(async ({ players, playerIds, isBot }) => {
  const { state } = await import("./js/state.js");
  const x01 = await import("./js/x01.js?v=2");
  for (const id of ["winner-overlay", "leg-overlay"]) document.getElementById(id).classList.remove("visible");
  const per = (v) => players.map(() => structuredClone(v));
  state.allPlayers = window.__players;
  state.cfg = { mode: "501", startScore: 100, players, playerIds, isBot, botLevel: "none",
    totalSets: 1, setsToWin: 1, setWins: per(0), currentSet: 1, totalLegs: 3, legsToWin: 2, legWins: per(0), currentLeg: 1,
    rounds: 20, healthData: null, currentLegStarter: 0, nextLegStarter: 0, firstLegStarter: 0, context: "casual",
    accumulated: { turnScores: per([]), historicThrows: per([]), checkoutAttempts: per(0), checkoutHits: per(0), checkoutScores: per([]), first9: per(null) },
    legStatsHistory: [] };
  await x01.startX01(0);
}, { players, playerIds, isBot });

// Throws into the running leg: "miss" = a full turn of misses, "out" = T20 D20.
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
const picker = (wrap) => page.evaluate((wrap) => {
  const el = document.getElementById(wrap);
  const buttons = [...el.querySelectorAll("button")];
  return {
    shown: el.style.display !== "none" && el.offsetParent !== null,
    idx: buttons.map((b) => Number(b.dataset.idx)),
    pressed: buttons.filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => Number(b.dataset.idx)),
    gold: buttons.filter((b) => /212, 175, 55/.test(b.style.borderColor)).map((b) => Number(b.dataset.idx)),
    disabled: buttons.map((b) => b.disabled),
    labels: buttons.map((b) => b.innerText.replace(/\s+/g, " ").trim()),
  };
}, wrap);
const pick = (btns, idx) => page.evaluate(({ btns, idx }) => document.querySelector(`#${btns} button[data-idx="${idx}"]`).click(), { btns, idx });
const highlighted = (p, idx) => p.pressed.join() === String(idx) && p.gold.join() === String(idx);
const added = () => page.evaluate(() => (window.__added || []).filter((a) => a.path === "dart_coach_analyses").map((a) => a.data));

/** Clicks an analyse button; returns the request it sent and the entry it saved. */
async function analyse(button, output) {
  const nReq = requests.length, nSaved = (await added()).length;
  await clickId(button);
  await page.waitForFunction(({ output }) => document.getElementById(output).textContent.includes("STUB-ANALYSE"), { output }, { timeout: 30000 });
  await page.waitForFunction((n) => (window.__added || []).filter((a) => a.path === "dart_coach_analyses").length > n, nSaved);
  const content = requests[nReq]?.messages[0].content;
  return { prompt: typeof content === "string" ? content : content?.[0]?.text, saved: (await added()).at(-1), count: requests.length - nReq };
}
const historyShows = async (pid) => {
  await page.waitForFunction((pid) => document.getElementById("coach-history-list").textContent.includes(`history of ${pid}`), pid, { timeout: 5000 }).catch(() => {});
  return page.evaluate((pid) => document.getElementById("coach-history-list").textContent.includes(`history of ${pid}`), pid);
};
/** Text prompt built for player B / A: stored stats, trend and leg figures of that id. */
const isPromptOf = (prompt, who, { stats = true } = {}) => {
  const [mine, other] = who === "b" ? ["77", "33"] : ["33", "77"];
  const stored = who === "b" ? "22.2" : "11.1";
  return prompt.includes(`Ø Aufnahme: ${mine} `) && !prompt.includes(`Ø Aufnahme: ${other} `) && (!stats || prompt.includes(`Ø Aufnahme (gesamt): ${stored}\n`));
};
const lastGame = (prompt) => prompt.split(/=== (?:LETZTE PARTIE|GESAMTES MATCH[^=]*) ===/)[1] || "";

const HUMANS = [["Sam", "Sam", "Bot"], ["pid-a", "pid-b", null], [false, false, true]];

console.log("— leg overlay, winner = second human");
await startMatch(...HUMANS);
await play("miss", "out");
await clickId("tab-btn-leg-analysis");
let p = await picker("coach-leg-player-selector");
check(p.shown && p.idx.join() === "0,1", `picker offers the 2 humans, no bot (${p.idx})`);
check(highlighted(p, 1), `second human highlighted (pressed ${p.pressed}, gold ${p.gold})`);
check(p.labels[0] !== p.labels[1], `same name: buttons still distinguishable (${p.labels.join(" | ")})`);
let r = await analyse("btn-coach-leg", "coach-output-leg");
check(r.count === 1 && isPromptOf(r.prompt, "b", { stats: false }), "request uses the second human's games");
check(/GEWONNEN/.test(lastGame(r.prompt)) && /Checkout-Quote 100 % \(1\/1\), Finish-Chancen 1\/1 \(100 %\)/.test(lastGame(r.prompt)), "leg figures are the second human's");
check(r.saved.playerId === "pid-b" && r.saved.type === "leg", `saved under the second human (${r.saved.playerId}, ${r.saved.type})`);

await pick("coach-leg-player-btns", 0);
p = await picker("coach-leg-player-selector");
check(highlighted(p, 0), "switched: first human highlighted");
check((await page.textContent("#coach-output-leg")) === "", "switched: the other player's analysis is gone");
r = await analyse("btn-coach-leg", "coach-output-leg");
check(isPromptOf(r.prompt, "a", { stats: false }) && !/GEWONNEN/.test(lastGame(r.prompt)) && r.saved.playerId === "pid-a", `first human: request and save follow (${r.saved.playerId})`);

console.log("— leg overlay, NEXT LEG while the analysis runs");
let release = holdCoach();
const nSaved = (await added()).length;
await clickId("btn-coach-leg");
await page.waitForTimeout(300);
p = await picker("coach-leg-player-selector");
check(p.disabled.every(Boolean), "choice is locked while the analysis runs");
await clickId("btn-next-leg-analysis");
await page.waitForTimeout(400);
release();
await page.waitForFunction((n) => (window.__added || []).filter((a) => a.path === "dart_coach_analyses").length > n, nSaved);
let s = (await added()).at(-1);
check(s.playerId === "pid-a" && s.legNumber === 1, `late answer still saved for that player and leg (${s.playerId}, leg ${s.legNumber})`);

console.log("— match overlay, winner = second human");
await play("out"); // second human starts leg 2 and wins the match
await clickId("tab-btn-analysis");
p = await picker("coach-player-selector");
check(p.shown && p.idx.join() === "0,1" && highlighted(p, 1), `2 buttons, second highlighted (${p.idx} / ${p.pressed})`);
check(await historyShows("pid-b"), "history of the second human is shown");
r = await analyse("btn-coach-winner", "coach-output-winner");
check(r.count === 1 && isPromptOf(r.prompt, "b") && /GEWONNEN/.test(lastGame(r.prompt)), "text request uses the second human");
check(r.saved.playerId === "pid-b", `text saved under the second human (${r.saved.playerId})`);

await page.evaluate(async (clip) => {
  const v = document.getElementById("video-preview");
  v.muted = true;
  v.src = URL.createObjectURL(await (await fetch(clip)).blob());
  document.getElementById("video-preview-wrap").style.display = "";
  document.getElementById("btn-video-analyze").style.display = "";
}, CLIP);
r = await analyse("btn-video-analyze", "coach-output-video");
check(r.prompt.includes("Drift bekannt (33%)"), "video request uses the second human's drift");
check(r.saved.playerId === "pid-b" && r.saved.type === "video", `video saved under the second human (${r.saved.playerId})`);

await pick("coach-player-btns", 0);
p = await picker("coach-player-selector");
check(highlighted(p, 0), "switched: first human highlighted");
check((await page.textContent("#coach-output-winner")) === "" && (await page.textContent("#coach-output-video")) === "", "switched: the other player's analyses are gone");
check(await historyShows("pid-a"), "history follows the choice");
r = await analyse("btn-coach-winner", "coach-output-winner");
check(isPromptOf(r.prompt, "a") && !/GEWONNEN/.test(lastGame(r.prompt)) && r.saved.playerId === "pid-a", `text follows (${r.saved.playerId})`);
r = await analyse("btn-video-analyze", "coach-output-video");
check(!r.prompt.includes("Drift bekannt") && r.saved.playerId === "pid-a", `video follows (${r.saved.playerId})`);

console.log("— match overlay, bot wins");
await startMatch(...HUMANS);
await page.evaluate(async () => {
  const { state } = await import("./js/state.js");
  state.x01.winner = 2;
  window._showWinner("Bot", 1);
});
p = await picker("coach-player-selector");
check(p.idx.join() === "0,1" && highlighted(p, 0), `default = first human, bot not offered (${p.idx} / ${p.pressed})`);
r = await analyse("btn-coach-winner", "coach-output-winner");
check(r.saved.playerId === "pid-a" && !/GEWONNEN/.test(lastGame(r.prompt)), "first human analysed, not as winner");

console.log("— Cricket after an X01 game");
await page.evaluate(async () => {
  const { state } = await import("./js/state.js");
  document.getElementById("winner-overlay").classList.remove("visible");
  state.cfg.mode = "Cricket";
  state.cr = { winner: 1, round: 4, turnScores: [[1, 1], [3, 2], []] };
  window._showWinner("Sam", 4);
});
p = await picker("coach-player-selector");
check(p.idx.join() === "0,1" && highlighted(p, 1), `Cricket winner highlighted (${p.pressed})`);
r = await analyse("btn-coach-winner", "coach-output-winner");
check(r.saved.playerId === "pid-b" && r.saved.mode === "Cricket", `saved under the winner (${r.saved.playerId})`);
check(lastGame(r.prompt).includes("Sam: Ø 2.5 Marks/Aufnahme → GEWONNEN") && !/Checkout \d|WURFSEQUENZ|aktuelle Session/.test(r.prompt), "Cricket figures, nothing left over from the X01 game");

console.log("— 1 human + bot");
await startMatch(["Sam", "Bot"], ["pid-b", null], [false, true]);
await play("out");
await clickId("tab-btn-leg-analysis");
p = await picker("coach-leg-player-selector");
check(!p.shown && p.idx.length === 0, "leg overlay: no picker");
r = await analyse("btn-coach-leg", "coach-output-leg");
check(r.saved.playerId === "pid-b", `leg: the human is analysed (${r.saved.playerId})`);
await clickId("btn-next-leg-analysis");
await page.waitForTimeout(400);
await page.evaluate(async () => {
  const { state } = await import("./js/state.js");
  state.x01.winner = 1; // the bot takes the match
  window._showWinner("Bot", 1);
});
await clickId("tab-btn-analysis");
p = await picker("coach-player-selector");
check(!p.shown && p.idx.length === 0 && await historyShows("pid-b"), "match overlay: no picker, the human's history");
r = await analyse("btn-coach-winner", "coach-output-winner");
check(r.saved.playerId === "pid-b", `match: the human is analysed even if the bot wins (${r.saved.playerId})`);

console.log("— Analyse tab, switching while the analysis runs");
await page.evaluate(() => {
  document.getElementById("winner-overlay").classList.remove("visible");
  document.querySelector('[data-sub="analyse"]').click();
});
await page.waitForSelector('#analyse-player-bar button[data-pid="pid-b"]', { state: "attached" });
const tabPick = (pid) => page.evaluate((pid) => document.querySelector(`#analyse-player-bar button[data-pid="${pid}"]`).click(), pid);
await tabPick("pid-a");
release = holdCoach();
const before = (await added()).length;
await page.evaluate(() => { const b = document.getElementById("btn-coach-analyse-tab"); b.disabled = false; b.click(); });
await page.waitForTimeout(300);
await tabPick("pid-b");
release();
await page.waitForFunction((n) => (window.__added || []).filter((a) => a.path === "dart_coach_analyses").length > n, before);
s = (await added()).at(-1);
check(s.playerId === "pid-a", `saved under the analysed player, not the one selected later (${s.playerId})`);
check((await page.textContent("#coach-output-analyse-tab")) === "", "that analysis is not shown under the other player");

check(!pageErrors.length, `no page errors ${pageErrors.join(" | ")}`);
await browser.close();
if (failures.length) { console.error(`\n${failures.length} failed:\n  ` + failures.join("\n  ")); process.exit(1); }
console.log("\ncoach-picker: all passed");
