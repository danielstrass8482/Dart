/**
 * tournament-legs.test.mjs — a tournament match is finished (winner advanced,
 * bracket updated) only when a player has won the MATCH, not after each leg
 * (js/setup.js saveGameToFirebase → js/tournament.js).
 *
 * Real tournament setup form, "play" buttons, leg overlay "next leg" and board
 * clicks; the tournament doc lives in an in-memory dartDB stub. Each leg is
 * shortened by setting the thrower's rest to 40 before the D20 click.
 *
 * A) round robin 501, first to 2 (A, B, A)      D) Cricket (always one leg)
 * B) knockout 301, 4 players, first to 2        E) older knockout doc whose `matches`
 * C) 1-leg match (as before)                       copy differs from the bracket
 *
 * Usage: npm test -- --only=tournament-legs [--browser=webkit]
 */
import { chromium, webkit } from "playwright";
import { firebaseStubs } from "./fixtures/firebase-stubs.mjs";

const WEBKIT = process.env.BROWSER === "webkit";
const BASE = process.env.BASE || "http://localhost:8973";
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
  const players = ["Anna", "Ben", "Cleo", "Dani"].map((name) => ({ id: `pid-${name}`, name, stats: {} }));
  window.__state.allPlayers = players;
  const copy = (v) => JSON.parse(JSON.stringify(v));
  window.__tn = {}; window.__updates = 0; window.__saved = [];
  const watchers = {};
  const db = window.dartDB;
  db.loadPlayers = async () => players;
  db.loadStats = async () => [];
  db.loadCoopGames = async () => [];
  db.loadCoachAnalyses = async () => [];
  db.updatePlayerStats = async () => {};
  db.saveGame = async (d) => { window.__saved.push(copy(d)); };
  db.saveTournament = async (d) => { const id = `tn${Object.keys(window.__tn).length + 1}`; window.__tn[id] = copy(d); return id; };
  db.getTournament = async (id) => ({ id, ...copy(window.__tn[id]) });
  db.updateTournament = async (id, d) => { window.__updates++; Object.assign(window.__tn[id], copy(d)); watchers[id]?.({ id, ...copy(window.__tn[id]) }); };
  db.watchTournament = (id, cb) => { watchers[id] = cb; cb({ id, ...copy(window.__tn[id]) }); return () => { delete watchers[id]; }; };
});

// ── helpers ──────────────────────────────────────────────────────
const create = async (format, mode, legs, names) => {
  await page.evaluate(() => {
    for (const id of ["winner-overlay", "leg-overlay"]) document.getElementById(id).classList.remove("visible");
    window.openTournamentSetup();
  });
  for (const [group, v] of [["format", format], ["mode", mode], ["legs", legs]]) await page.click(`#tn-${group}-group [data-value="${v}"]`);
  for (const n of names) await page.check(`[id="tnp-pid-${n}"]`);
  await page.click("#btn-create-tournament");
  await page.waitForFunction(() => document.getElementById("tournament-view").classList.contains("active"));
  return page.evaluate(() => `tn${Object.keys(window.__tn).length}`);
};
const tn = (id) => page.evaluate((id) => window.__tn[id], id);
const screen = () => page.evaluate(() => document.querySelector(".screen.active")?.id);
const visible = (id) => page.evaluate((id) => document.getElementById(id).classList.contains("visible"), id);
const click = async (boardId, label) => {
  const p = await page.evaluate(async ([boardId, label]) => {
    const { R, CX, CY } = await import("./js/board.js?v=2");
    const radius = label === "Bull" ? 0 : label === "D20" ? (R.dblIn + R.dblOut) / 2 : (R.dblOut + R.miss) / 2;
    const a = label === "Miss" ? Math.PI / 3 : 0;
    const svg = document.getElementById(boardId);
    const pt = svg.createSVGPoint();
    pt.x = CX + radius * Math.sin(a); pt.y = CY - radius * Math.cos(a);
    const s = pt.matrixTransform(svg.getScreenCTM());
    return { x: s.x, y: s.y };
  }, [boardId, label]);
  await page.mouse.click(p.x, p.y);
};
/** Play button of a match; returns the two players the game starts with. */
const play = async (matchId) => {
  await page.click(`.btn-start-match[data-match-id="${matchId}"]`);
  await page.waitForFunction(() => ["x01", "cricket"].includes(document.querySelector(".screen.active")?.id));
  await page.waitForTimeout(150);
  return page.evaluate(() => [...window.__state.cfg.players]);
};
/** Current X01 leg: player `name` checks out with D20 (the other one misses first if it is their turn). */
const winLeg = async (name) => {
  const want = await page.evaluate((n) => window.__state.cfg.players.indexOf(n), name);
  if (want < 0) throw new Error(`${name} is not in this match`);
  if (await page.evaluate(() => window.__state.x01.current) !== want) {
    for (let i = 0; i < 3; i++) await click("board-svg", "Miss");
    await page.waitForFunction((w) => window.__state.x01.current === w && window.__state.x01.throws.length === 0, want);
  }
  await page.evaluate((w) => { window.__state.x01.scores[w] = 40; }, want);
  await click("board-svg", "D20");
  await page.waitForFunction(() => window.__state.x01.winner != null);
  await page.waitForTimeout(250);
};
const nextLeg = async () => {
  await page.click("#btn-next-leg");
  await page.waitForFunction(() => window.__state.x01.winner == null);
  await page.waitForTimeout(150);
};
const match = (t, id) => (t.bracket?.rounds.flatMap((r) => r.matches) || t.matches).find((m) => m.id === id);
const row = (t, name) => { const s = t.standings[t.players.indexOf(name)]; return [s.wins, s.losses, s.legsFor, s.legsAgainst]; };

// ── A) round robin, first to 2 ───────────────────────────────────
console.log("A) round robin 501, best of 3");
let id = await create("round_robin", "501", 3, ["Anna", "Ben"]);
eq(await play("m0_1"), ["Anna", "Ben"], "match started");
await winLeg("Anna");
let t = await tn(id);
eq([t.matches[0].status, t.matches[0].winner, t.status, t.winner], ["pending", null, "running", null], "leg 1: match and tournament still open");
eq(row(t, "Anna"), [0, 0, 0, 0], "leg 1: standings untouched");
eq([await visible("leg-overlay"), await visible("winner-overlay"), await screen()], [true, false, "x01"], "leg 1: leg overlay over the game screen");
await nextLeg();
eq(await screen(), "x01", "leg 2 runs on the game screen");
await winLeg("Ben");
t = await tn(id);
eq([t.matches[0].status, t.status], ["pending", "running"], "1:1: still open");
await nextLeg();
await winLeg("Anna");
await page.waitForFunction((id) => window.__tn[id].status === "finished", id, { timeout: 5000 }).catch(() => {});
t = await tn(id);
eq([t.matches[0].status, t.matches[0].winner, t.matches[0].score, t.status, t.winner], ["finished", 0, "2-1", "finished", "Anna"], "2:1: match and tournament finished");
eq([row(t, "Anna"), row(t, "Ben")], [[1, 0, 2, 1], [0, 1, 1, 2]], "standings counted once");
eq(await visible("winner-overlay"), true, "match overlay shown");
eq(await page.evaluate(() => window.__saved.length), 3, "every leg still saved as its own game doc");

// Three players: a match that is not between the first two tournament players.
id = await create("round_robin", "501", 1, ["Anna", "Ben", "Cleo"]);
eq(await play("m1_2"), ["Ben", "Cleo"], "3 players: Ben – Cleo");
await winLeg("Cleo");
await page.waitForTimeout(200);
t = await tn(id);
eq([t.matches[2].winner, t.matches[2].score, row(t, "Anna"), row(t, "Ben"), row(t, "Cleo")],
  [2, "0-1", [0, 0, 0, 0], [0, 1, 0, 1], [1, 0, 1, 0]], "3 players: the win goes to the player who won");

// ── B) knockout, 4 players, first to 2 ───────────────────────────
console.log("B) knockout 301, 4 players, best of 3");
id = await create("knockout", "301", 3, ["Anna", "Ben", "Cleo", "Dani"]);
t = await tn(id);
const winners = [];
for (const mid of ["r0m0", "r0m1"]) {
  const m = match(t, mid);
  const pair = [t.players[m.player1], t.players[m.player2]];
  eq(await play(mid), pair, `${mid}: starts the pairing shown in the bracket`);
  const w = pair[1];
  await winLeg(w);
  let now = await tn(id);
  eq([match(now, mid).status, match(now, "r1m0")[mid === "r0m0" ? "player1" : "player2"]], ["pending", null], `${mid} leg 1: open, nobody advanced`);
  await nextLeg();
  await winLeg(w);
  await page.waitForTimeout(200);
  now = await tn(id);
  eq([match(now, mid).status, match(now, mid).score, match(now, "r1m0")[mid === "r0m0" ? "player1" : "player2"], now.status],
    ["finished", "0-2", now.players.indexOf(w), "running"], `${mid} 0:2: finished, winner advanced`);
  winners.push(w);
  await page.evaluate((id) => { document.getElementById("winner-overlay").classList.remove("visible"); window.openTournamentView(id); }, id);
}
if (await page.locator('.btn-start-match[data-match-id="r1m0"]').count()) {
  eq(await play("r1m0"), winners, "final: the two match winners");
  await winLeg(winners[0]);
  t = await tn(id);
  eq([match(t, "r1m0").status, t.status], ["pending", "running"], "final leg 1: open");
  await nextLeg();
  await winLeg(winners[0]);
  await page.waitForTimeout(200);
  t = await tn(id);
  eq([match(t, "r1m0").status, t.status, t.winner], ["finished", "finished", winners[0]], "final 2:0: tournament finished");
} else check(false, "final can be started");

// ── C) 1 leg, as before ──────────────────────────────────────────
console.log("C) 1-leg match");
id = await create("round_robin", "501", 1, ["Anna", "Ben"]);
await play("m0_1");
await winLeg("Ben");
await page.waitForTimeout(200);
t = await tn(id);
eq([t.matches[0].status, t.matches[0].score, t.status, t.winner], ["finished", "0-1", "finished", "Ben"], "finished after the only leg");

// ── D) Cricket (one leg per tournament match) ────────────────────
console.log("D) Cricket");
id = await create("round_robin", "Cricket", 3, ["Anna", "Ben"]);
await play("m0_1");
await page.evaluate(() => { const m = window.__state.cr.marks[0]; for (const k of Object.keys(m)) m[k] = 3; m[25] = 1; });
await click("board-svg-cricket", "Bull");
await page.waitForFunction(() => window.__state.cr.winner != null);
await page.waitForTimeout(200);
t = await tn(id);
eq([t.matches[0].status, t.matches[0].score, t.status, t.winner], ["finished", "1-0", "finished", "Anna"], "Cricket match finished after its one game");

// ── E) existing knockout doc: `matches` copy differs from the bracket ──
console.log("E) older knockout doc");
await page.evaluate(() => {
  for (const id of ["winner-overlay", "leg-overlay"]) document.getElementById(id).classList.remove("visible");
  const m = (mid, player1, player2) => ({ id: mid, player1, player2, status: "pending", winner: null, score: "" });
  window.__tn.old = { name: "Alt", status: "running", format: "knockout", mode: "301", legs: 1,
    players: ["Anna", "Ben", "Cleo", "Dani"], playerIds: ["pid-Anna", "pid-Ben", "pid-Cleo", "pid-Dani"],
    matches: [m("r0m0", 0, 1), m("r0m1", 2, 3)],
    bracket: { rounds: [{ name: "Runde 1", matches: [m("r0m0", 0, 2), m("r0m1", 1, 3)] }, { name: "Finale", matches: [m("r1m0", null, null)] }] },
    standings: [0, 1, 2, 3].map((playerIdx) => ({ playerIdx, wins: 0, losses: 0, legsFor: 0, legsAgainst: 0 })), winner: null };
  window.openTournamentView("old");
});
eq(await play("r0m0"), ["Anna", "Cleo"], "starts the bracket pairing, not the copy");
await winLeg("Cleo");
await page.waitForTimeout(200);
t = await tn("old");
eq([match(t, "r0m0").status, match(t, "r1m0").player1], ["finished", 2], "bracket match finished, winner advanced");
await page.evaluate(() => { document.getElementById("winner-overlay").classList.remove("visible"); window.openTournamentView("old"); });
await play("r0m1");
await winLeg("Ben");
await page.waitForTimeout(200);
await page.evaluate(() => { document.getElementById("winner-overlay").classList.remove("visible"); window.openTournamentView("old"); });
await play("r1m0");
await winLeg("Ben");
await page.waitForTimeout(200);
t = await tn("old");
eq([t.status, t.winner], ["finished", "Ben"], "tournament finishes although the stale copy stays pending");

eq(pageErrors, [], "no page errors");
await browser.close();
console.log(failures.length ? `\n${failures.length} FAILED` : "\nall passed");
process.exit(failures.length ? 1 : 0);
