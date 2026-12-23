/**
 * cricket-layout.test.mjs — Cricket screen: large board left / panel right in
 * landscape, marks as 3 dots turning green, dead numbers, portrait.
 *
 * Real app, real board clicks, 2 and 4 players. Strictly offline (Firebase SDK
 * stubbed, everything else external blocked).
 *
 * Usage: npm test -- --only=cricket-layout
 * SHOTS=<dir> writes PNGs of the states.
 */
import { chromium as _chromium, webkit } from "playwright";
import { firebaseStubs } from "./fixtures/firebase-stubs.mjs";
const WEBKIT = process.env.BROWSER === "webkit";

const BASE = process.env.BASE || "http://localhost:8973";
const SHOTS = process.env.SHOTS;
const STUBS = firebaseStubs("https://stub-storage.test/");
const failures = [];
const check = (cond, msg) => { if (!cond) { failures.push(msg); console.log("  FAIL", msg); } else console.log("  ok ", msg); };

const browser = WEBKIT ? await webkit.launch() : await _chromium.launch();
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
await page.evaluate(async () => { window.__state = (await import("./js/state.js")).state; });

const start = (players) => page.evaluate(async (players) => {
  const { state } = await import("./js/state.js");
  const { startCricket } = await import("./js/cricket.js");
  state.cfg = { mode: "Cricket", players, playerIds: players.map((_, i) => `p${i}`), isBot: players.map(() => false), botLevel: "none" };
  startCricket();
}, players);

// Real pointer events on the board at the middle of a segment.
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
const current = () => page.evaluate(() => window.__state.cr.current);
const nextPlayer = (before) => page.waitForFunction((b) => window.__state.cr.current !== b, before);
/** One turn; fewer than 3 darts are ended with the "count & next" button. */
const turn = async (...darts) => {
  const before = await current();
  for (const d of darts) await click(d);
  if (darts.length < 3) await page.click("#cr-next");
  await nextPlayer(before);
};

const table = () => page.evaluate(() => {
  const rows = {};
  for (const tr of document.querySelectorAll("#cr-table tr[data-target]")) {
    rows[tr.dataset.target] = {
      dead: tr.classList.contains("cr-dead"),
      struck: getComputedStyle(tr.querySelector(".cr-num")).textDecorationLine.includes("line-through"),
      marks: [...tr.querySelectorAll(".cricket-mark")].map((m) => Number(m.dataset.marks)),
      // "●●○" = 2 of 3 dots filled
      shapes: [...tr.querySelectorAll(".cricket-mark")].map((m) => [...m.querySelectorAll("circle")].map((c) => (c.classList.contains("on") ? "●" : "○")).join("")),
      fills: [...tr.querySelectorAll(".cr-dot.on:not(.fresh)")].map((c) => getComputedStyle(c).fill),
    };
  }
  return { rows, points: [...document.querySelectorAll("#cr-table .cricket-points")].map((e) => Number(e.textContent)) };
});
const SHAPE = ["○○○", "●○○", "●●○", "●●●"];
const GREEN = "rgb(46, 201, 113)";

const layout = () => page.evaluate(() => {
  const box = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
  const wrap = document.querySelector("#cricket .cricket-board");
  const marks = [...document.querySelectorAll("#cr-table .cr-dot:not(.fresh)")].map((e) => Math.min(e.getBoundingClientRect().width, e.getBoundingClientRect().height));
  return {
    vw: innerWidth, vh: innerHeight,
    board: box("#board-svg-cricket"), wrap: box("#cricket .board-wrap"), table: box("#cricket .cricket-board"),
    slots: box("#cr-slots"), next: box("#cr-next"), panel: box("#cricket .side-panel"),
    panelShown: getComputedStyle(document.querySelector("#cricket .side-panel")).display !== "none",
    nextVisible: getComputedStyle(document.getElementById("cr-next")).visibility === "visible",
    tableScrollY: wrap.scrollHeight - wrap.clientHeight, tableScrollX: wrap.scrollWidth - wrap.clientWidth,
    pageScrollX: document.documentElement.scrollWidth - innerWidth,
    minMark: Math.min(...marks),
  };
});
const inside = (b, l) => b.h > 0 && b.l >= -0.5 && b.t >= -0.5 && b.r <= l.vw + 0.5 && b.b <= l.vh + 0.5;
const overlap = (a, b) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 1 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 1;

async function checkLandscape(tag, { scrollAllowed = false, minMark = 28 } = {}) {
  const l = await layout();
  check(l.panelShown && l.table.l >= l.wrap.r - 0.5 && l.panel.l >= l.wrap.r - 0.5, `${tag}: table and controls in a panel right of the board`);
  check(await page.evaluate(() => [...document.querySelectorAll("#cr-table tr[data-target]")].every((tr) => tr.querySelector(".cr-num").getBoundingClientRect().right <= tr.querySelector(".cr-dots").getBoundingClientRect().left)), `${tag}: number does not cover the dots`);
  check(!overlap(l.board, l.table) && !overlap(l.board, l.panel) && !overlap(l.table, l.panel), `${tag}: board, table, controls do not overlap`);
  const size = Math.min(l.board.w, l.board.h);
  check(size >= 0.55 * l.vw, `${tag}: board ${Math.round(size)} px = ${Math.round((100 * size) / l.vw)} % of width (≥ 55)`);
  check([l.board, l.slots, l.next].every((b) => inside(b, l)), `${tag}: board, dart slots and button fully on screen`);
  check(l.pageScrollX <= 0 && l.tableScrollX <= 0, `${tag}: no horizontal scroll`);
  if (!scrollAllowed) check(l.tableScrollY <= 0, `${tag}: score table fits without scrolling (${l.tableScrollY})`);
  check(l.minMark >= minMark, `${tag}: smallest dot ${l.minMark.toFixed(1)} px (≥ ${minMark})`);
}
const shot = async (name) => { if (!SHOTS || WEBKIT) return; await page.waitForTimeout(750); /* pulse over */ await page.screenshot({ path: `${SHOTS}/${name}.png` }); };

async function checkMarks(tag, expected, points) {
  const t = await table();
  for (const [target, marks] of Object.entries(expected)) {
    const row = t.rows[target];
    const dead = marks.every((m) => m === 3);
    check(row.marks.join() === marks.join() && row.shapes.join() === marks.map((m) => SHAPE[m]).join(),
      `${tag}: ${target} marks ${row.marks.join()} shapes [${row.shapes}]`);
    check(row.fills.every((f) => (f === GREEN) === !dead), `${tag}: ${target} dots ${dead ? "grey" : "green"}`);
    check(row.dead === dead && row.struck === dead, `${tag}: ${target} ${dead ? "dead (struck through)" : "alive"}`);
  }
  check(t.points.join() === points.join(), `${tag}: points ${t.points.join()}`);
}

// ── 2 players ─────────────────────────────────────────────────────
console.log("2 players");
await start(["Anna", "Ben"]);
let l = await layout();
check(!l.nextVisible, "button hidden before the first dart");
const boardBefore = l.board, tableBefore = l.table;
await click("T20");                                   // Anna: 20 closed
l = await layout();
check(l.nextVisible && l.board.w === boardBefore.w && l.table.h === tableBefore.h, `button appears without moving board or table (${l.nextVisible} ${boardBefore.w}→${l.board.w} ${tableBefore.h}→${l.table.h})`);
await click("19"); await click("D18");                // 19 one dot, 18 two dots
await nextPlayer(0);
await turn("T20", "17", "Miss");                      // Ben: 20 closed → dead, 17 one dot
await turn("T19", "D16", "S25");                      // Anna: 19 closed (+19 points), 16 two, Bull one
await turn("18");                                     // Ben via button: 18 one dot
await checkMarks("2p", { 20: [3, 3], 19: [3, 0], 18: [2, 1], 17: [0, 1], 16: [2, 0], 15: [0, 0], 25: [1, 0] }, [19, 0]);
await click("T20");                                   // dead number: no points
await click("Bull");                                  // Anna Bull 1 + 2 = closed
await checkMarks("2p dead", { 20: [3, 3], 25: [3, 0] }, [19, 0]);
await checkLandscape("1280×800, 2 players");
await shot("landscape-2p-1280x800");
await page.setViewportSize({ width: 1194, height: 834 });
await checkLandscape("1194×834, 2 players");
await shot("landscape-2p-1194x834");

// Button pressed right after the third dart: exactly one turn change.
await click("Miss");
await page.click("#cr-next");
await page.waitForTimeout(700);
check((await current()) === 1, "button right after dart 3 does not skip a player");

// ── 4 players ─────────────────────────────────────────────────────
console.log("4 players");
await page.setViewportSize({ width: 1280, height: 800 });
await start(["Anna", "Ben", "Christopher-Maximilian", "Dora"]);
await turn("T20", "19", "D18");
await turn("T20", "T17", "D16");
await turn("T20", "D19", "S25");
await turn("T20", "15", "Bull");
await turn("T19", "T18", "Miss");
await checkMarks("4p", { 20: [3, 3, 3, 3], 19: [3, 0, 2, 0], 18: [3, 0, 0, 0], 17: [0, 3, 0, 0], 16: [0, 2, 0, 0], 15: [0, 0, 0, 1], 25: [0, 0, 1, 2] }, [55, 0, 0, 0]);
await click("T17");
await checkLandscape("1280×800, 4 players", { minMark: 18 });
await shot("landscape-4p-1280x800");
await page.setViewportSize({ width: 1194, height: 834 });
await checkLandscape("1194×834, 4 players", { minMark: 18 });
await shot("landscape-4p-1194x834");

// Undo takes back the running turn (T17 by player 2 = 51 points).
check((await table()).points[1] === 51, "T17 on a closed own number scores");
await page.click("#cr-undo");
check((await table()).points.join() === "55,0,0,0", "undo removes it from the table");

// ── 8 players and a phone held sideways: only the panel may scroll ──
await start(["A1", "B2", "C3", "D4", "E5", "F6", "G7", "H8"]);
await click("T20");
await checkLandscape("1194×834, 8 players", { scrollAllowed: true, minMark: 8 });
await page.setViewportSize({ width: 844, height: 390 });
await start(["Anna", "Ben"]);
await click("T20");
l = await layout();
check(l.pageScrollX <= 0 && l.table.l >= l.wrap.r - 0.5 && [l.slots, l.next].every((b) => inside(b, l)), "844×390: side by side, controls on screen");

// ── Portrait: table above the board, no side panel ─────────────────
console.log("portrait");
await page.setViewportSize({ width: 834, height: 1194 });
await start(["Anna", "Ben"]);
// Cricket is a landscape game: the app asks to rotate. Check the screen behind it.
await page.addStyleTag({ content: "#rotate-overlay{display:none!important}" });
await turn("T20", "19", "D18");
await turn("T20", "17", "Miss");
await click("D16");
await checkMarks("portrait", { 20: [3, 3], 19: [1, 0], 18: [2, 0], 17: [0, 1], 16: [2, 0] }, [0, 0]);
l = await layout();
// Since 2026-12-23 the panel holds only the darts row with Undo below the board in portrait.
check(l.table.b <= l.wrap.t + 0.5 && l.panel.t >= l.wrap.b - 0.5 && inside(l.slots, l), "portrait: table above the board, darts row below it");
check(await page.evaluate(() => !document.getElementById("cr-next").offsetParent && !document.getElementById("cr-legend").offsetParent), "portrait: no next button / legend");
check(l.board.h > 0 && l.board.b <= l.vh + 0.5 && l.pageScrollX <= 0 && l.tableScrollX <= 0, "portrait: board renders, no horizontal scroll");
await shot("portrait-834x1194");

check(!pageErrors.length, `no page errors (${pageErrors.join(" | ")})`);
await browser.close();
if (failures.length) { console.log(`\n${failures.length} FAILURES`); process.exit(1); }
console.log("\ncricket layout ok");
