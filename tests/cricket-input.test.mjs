/**
 * cricket-input.test.mjs — entering darts in Cricket (js/cricket.js).
 *
 * Real pointer events on the board, once with the mouse and once with touch:
 *  - every segment (S/D/T 1–20, both bulls, miss) registers exactly once, gives the
 *    right marks, slot text, segment flash and a marker at the tap position
 *  - 1, 2, 3 markers after 3 taps; earlier visits come back with the player (as X01)
 *  - dots pulse when hit, points on closed-vs-open, dead number
 *  - points only for this dart's marks beyond 3 (3 × T20 = 0+60+60); undo takes back exactly those
 *  - win check: all closed but behind = no win; undo of the winning dart re-opens the leg
 *  - undo dart by dart: marker, dot, points, across the change of player and the button
 *  - the saved leg contains the hit positions; the next leg starts empty; a win by
 *    player 1 with dart 3 does not advance the finished leg
 *  - coach drift ignores Cricket positions; old Cricket docs without them still render
 *
 * Usage: npm test -- --only=cricket-input [--browser=webkit]
 */
import { chromium, webkit } from "playwright";
import { firebaseStubs } from "./fixtures/firebase-stubs.mjs";

const BASE = process.env.BASE || "http://localhost:8973";
const STUBS = firebaseStubs("https://stub-storage.test/");
const failures = [];
const check = (cond, msg) => { if (!cond) { failures.push(msg); console.log("  FAIL", msg); } else console.log("  ok ", msg); };
const eq = (a, b, msg) => { const x = JSON.stringify(a), y = JSON.stringify(b); check(x === y, x === y ? msg : `${msg} — got ${x}, want ${y}`); };

const browser = await (process.env.BROWSER === "webkit" ? webkit : chromium).launch();

async function suite(touch) {
  const mode = touch ? "touch" : "mouse";
  console.log(`\n── ${mode} ──`);
  const ctx = await browser.newContext({ serviceWorkers: "block", viewport: touch ? { width: 1194, height: 834 } : { width: 1280, height: 800 }, hasTouch: touch });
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
  await page.evaluate(async () => {
    const [{ state }, C, B] = [(await import("./js/state.js")), await import("./js/cricket.js"), await import("./js/board.js?v=2")];
    Object.assign(window, { __S: state, __C: C, __B: B, __saved: [] });
    window.dartDB.updatePlayerStats = async () => {};
    window.dartDB.saveGame = async (d) => { window.__saved.push(JSON.parse(JSON.stringify(d))); };
    window.__start = (n = 2, cfg = {}) => {
      state.cfg = { mode: "Cricket", players: ["Anna", "Ben", "Cleo", "Dora"].slice(0, n), playerIds: ["a", "b", "c", "d"].slice(0, n), isBot: Array(n).fill(false), botLevel: "none", ...cfg };
      C.startCricket();
    };
  });
  const start = (n, cfg) => page.evaluate(([n, cfg]) => window.__start(n, cfg), [n, cfg]);

  /** Taps the middle of a segment (+ offset in SVG units); returns the SVG position. */
  const tap = async (label, off = 0) => {
    const p = await page.evaluate(([label, off]) => {
      const { R, CX, CY, SECTORS } = window.__B, mid = (a, b) => (a + b) / 2;
      let r, a = 0;
      if (label === "Bull") r = 0;
      else if (label === "Bull 25") r = mid(R.bull, R.bull25);
      else if (label === "Miss") { r = 195; a = 1; }
      else {
        r = label[0] === "T" ? mid(R.triIn, R.triOut) : label[0] === "D" ? mid(R.dblIn, R.dblOut) : mid(R.triOut, R.dblIn);
        a = (SECTORS.indexOf(Number(label.replace(/\D/g, ""))) * 18 * Math.PI) / 180;
      }
      const svg = document.getElementById("board-svg-cricket"), pt = svg.createSVGPoint();
      pt.x = CX + r * Math.sin(a) + off; pt.y = CY - r * Math.cos(a);
      const s = pt.matrixTransform(svg.getScreenCTM());
      return { x: s.x, y: s.y, sx: pt.x, sy: pt.y };
    }, [label, off]);
    if (touch) await page.touchscreen.tap(p.x, p.y); else await page.mouse.click(p.x, p.y);
    return [p.sx, p.sy];
  };
  const snap = () => page.evaluate(() => ({
    current: __S.cr.current, round: __S.cr.round, throws: __S.cr.throws.map((d) => d.label), marks: __S.cr.marks, points: __S.cr.points,
    slots: [0, 1, 2].map((i) => document.getElementById(`cr-slot-${i}`).innerText.replace(/\s+/g, " ").trim()),
    cls: [0, 1, 2].map((i) => document.getElementById(`cr-slot-${i}`).className),
    markers: [...document.querySelectorAll("#board-svg-cricket-hits circle[r='3']")].map((c) => [Number(c.getAttribute("cx")), Number(c.getAttribute("cy"))]),
    dots: Object.fromEntries([...document.querySelectorAll("#cr-table tr[data-target]")].map((tr) => [tr.dataset.target, [...tr.querySelectorAll(".cricket-mark")].map((m) => m.querySelectorAll(".cr-dot.on").length)])),
    fresh: document.querySelectorAll("#cr-table .cr-dot.fresh").length, freshPts: document.querySelectorAll("#cr-table .cricket-points.fresh").length,
    dead: [...document.querySelectorAll("#cr-table tr.cr-dead")].map((tr) => tr.dataset.target),
    shownPoints: [...document.querySelectorAll("#cr-table .cricket-points")].map((e) => Number(e.textContent)),
    undo: !document.getElementById("cr-undo").disabled,
  }));
  const near = (a, b) => a.length === b.length && a.every((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1]) < 1);
  const turnOf = (i) => page.waitForFunction((i) => __S.cr.current === i, i);
  const undo = () => page.click("#cr-undo");

  // ── every segment ───────────────────────────────────────────────
  const labels = [];
  for (let n = 1; n <= 20; n++) labels.push(`${n}`, `D${n}`, `T${n}`);
  labels.push("Bull 25", "Bull", "Miss");
  const bad = [];
  for (const l of labels) {
    await start(2);
    const pos = await tap(l);
    const s = await snap();
    const num = l.startsWith("Bull") ? 25 : Number(l.replace(/\D/g, "")) || 0;
    const counts = num >= 15;
    const m = !counts ? 0 : l === "Bull" || l[0] === "D" ? 2 : l[0] === "T" ? 3 : 1;
    const total = Object.values(s.marks[0]).reduce((a, b) => a + b, 0);
    const ok = s.throws.join() === l && total === m && (!counts || (s.marks[0][num] === m && s.dots[num][0] === m)) && s.fresh === m
      && s.slots[0] === (counts ? l : `${l} zählt nicht`) && s.cls[0].includes(counts ? "hit" : "no-mark") && near(s.markers, [pos]) && s.points.join() === "0,0";
    if (!ok) bad.push(`${l}: ${JSON.stringify([s.throws, total, s.slots[0], s.markers, pos])}`);
  }
  check(!bad.length, `${labels.length} segments: one dart, right marks, slot, marker each ${bad.join(" | ")}`);

  // ── flash really visible (sampled while it runs) ────────────────
  for (const l of ["T19", "Bull 25", "7", "Miss"]) {
    await start(2);
    await tap(l);
    const seen = await page.waitForFunction(() => { const e = document.querySelector("#board-svg-cricket-hits > :has(animate)"); return e && Number(getComputedStyle(e).opacity) > 0.3; }, null, { timeout: 900, polling: "raf" }).then(() => true, () => false);
    check(seen, `${l}: segment flash visible`);
  }
  await page.waitForTimeout(700);
  check(await page.evaluate(() => !document.querySelector("#board-svg-cricket-hits animate")), "flash is gone afterwards");

  // ── markers: 1, 2, 3; earlier visits; undo ──────────────────────
  await start(2);
  let s = await snap();
  check(!s.undo && !s.markers.length, "start: no marker, undo disabled");
  const A = [];
  for (const [i, l] of ["T20", "5", "D18"].entries()) {
    A.push(await tap(l, i));
    s = await snap();
    check(near(s.markers, A), `tap ${i + 1}: exactly ${i + 1} marker(s) at the tap positions (${s.markers.length})`);
  }
  await tap("T17");
  eq((await snap()).throws, ["T20", "5", "D18"], "a 4th tap during the change of player is ignored");
  await turnOf(1);
  s = await snap();
  eq([s.markers.length, s.slots], [0, ["—", "—", "—"]], "player 2: own (empty) board and slots");
  const Bp = [await tap("T20"), await tap("Miss")];
  check(near((await snap()).markers, Bp), "player 2: only own markers");
  eq((await snap()).dead, ["20"], "20 closed by both → dead");
  await tap("T20");
  s = await snap();
  eq([s.points, s.slots[2], s.fresh], [[0, 0], "T20 zählt nicht", 0], "T20 on the dead number: no points, visibly no mark");
  await turnOf(0);
  s = await snap();
  check(near(s.markers, A), "player 1 again: markers of the earlier visit");
  const D = await tap("19");
  check(near((await snap()).markers, [...A, D]), "earlier visit + new dart");
  await undo();
  s = await snap();
  check(near(s.markers, A) && s.current === 0 && s.dots[19][0] === 0, "undo removes the last marker and its dot, same player");
  await undo();
  s = await snap();
  eq([s.current, s.throws, s.markers.length, s.round], [1, ["T20", "Miss"], 2, 1], "undo across the change of player: dart 3 of player 2 taken back");
  await undo(); await undo();
  s = await snap();
  eq([s.current, s.throws, s.dead, s.dots[20]], [1, [], [], [3, 0]], "undo re-opens the dead number");
  await undo(); await undo(); await undo();
  s = await snap();
  eq([s.current, s.throws, s.markers.length, s.dots[20], s.undo], [0, [], 0, [0, 0], false], "undo back to the start");

  // ── dots 1-2-3, points, count & next ────────────────────────────
  await start(4);
  for (let i = 1; i <= 3; i++) {
    await tap("20", i);
    s = await snap();
    eq([s.dots[20], s.fresh], [[i, 0, 0, 0], 1], `hit ${i}: ${i} dot(s), one pulsing`);
  }
  await turnOf(1);
  check((await snap()).fresh === 0, "no pulse after the change of player");
  await tap("19");
  await page.click("#cr-next");
  s = await snap();
  eq([s.current, s.throws], [2, []], "count & next with 1 dart");
  await undo();
  s = await snap();
  eq([s.current, s.throws, s.dots[19][1]], [1, ["19"], 1], "undo after the button brings the visit back with its dart");
  await page.click("#cr-next");
  for (const i of [2, 3]) { await tap("Miss"); await page.click("#cr-next"); await turnOf((i + 1) % 4); }
  await tap("D20");
  s = await snap();
  eq([s.shownPoints, s.slots[0], s.dots[20], s.freshPts], [[40, 0, 0, 0], "D20 +40", [3, 0, 0, 0], 1], "own closed, others open: points, no 4th dot");
  await undo();
  s = await snap();
  eq([s.shownPoints, s.dots[20], s.dead], [[0, 0, 0, 0], [3, 0, 0, 0], []], "undo removes the points");

  // ── points: only this dart's marks beyond 3; undo step by step ──
  /** Throws darts in the first visit of leg 1, checks points/marks after each, then undoes them one by one. */
  const pointsVisit = async (msg, darts, want, before = {}) => {
    await start(2);
    await page.evaluate((b) => { for (const [pi, n, m] of b.marks || []) __S.cr.marks[pi][n] = m; __C.renderCricket(); }, before);
    const state = async () => { const x = await snap(); return [x.shownPoints, x.points, x.marks, x.dots, x.throws, x.slots]; };
    const seen = [await state()], pts = [];
    for (const [i, l] of darts.entries()) {
      await tap(l, i);
      seen.push(await state());
      pts.push(seen[i + 1][1][0] - seen[i][1][0]);
    }
    eq([pts, (await snap()).shownPoints], [want, [want.reduce((a, b) => a + b, 0), 0]], `${msg}: +${want.join(" +")}`);
    const wrong = [];
    for (let i = darts.length - 1; i >= 0; i--) { await undo(); if (JSON.stringify(await state()) !== JSON.stringify(seen[i])) wrong.push(i + 1); }
    s = await snap();
    eq([wrong, s.current, s.round, s.undo], [[], 0, 1, false], `${msg}: undo of each dart restores marks, points and slots, back to dart 1 of the first visit`);
  };
  await pointsVisit("T20 T20 T20", ["T20", "T20", "T20"], [0, 60, 60]);
  await pointsVisit("T20 on 2 marks", ["D20", "T20"], [0, 40]);
  await pointsVisit("T20 on 1 mark", ["20", "T20", "20"], [0, 20, 20]);
  await pointsVisit("bull 2+2+1", ["Bull", "Bull", "Bull 25"], [0, 25, 25]);
  await pointsVisit("opponent has closed 20", ["T20", "T20", "T20"], [0, 0, 0], { marks: [[1, 20, 3]] });

  // S20 × 5 over two visits, undone across the change of player
  await start(2);
  const five = [];
  for (let i = 0; i < 5; i++) {
    if (i === 3) { await turnOf(1); await tap("Miss"); await page.click("#cr-next"); }
    await tap("20", i % 3);
    five.push((await snap()).points[0]);
  }
  eq(five, [0, 0, 0, 20, 40], "S20 × 5: +0 +0 +0 +20 +20");
  await undo();
  eq((await snap()).points, [20, 0], "undo of the 5th S20: −20");
  await undo();
  s = await snap();
  eq([s.points, s.marks[0][20]], [[0, 0], 3], "undo of the 4th S20: 0 points, still closed");

  // ── win check: points decide, undo of the winning dart ──────────
  await start(2, { totalLegs: 3, legsToWin: 2, currentLeg: 1, legWins: [0, 0], legStatsHistory: [] });
  for (const l of ["T20", "T19", "T18"]) await tap(l);
  await turnOf(1);
  for (const l of ["T17", "T17", "Miss"]) await tap(l);
  await turnOf(0);
  for (const l of ["T17", "T16", "T15"]) await tap(l);
  await turnOf(1);
  await tap("Miss"); await page.click("#cr-next");
  await tap("Bull"); await tap("Bull 25");
  const win = () => page.evaluate(() => [__S.cr.winner, __S.cr.points, __S.cfg.legWins, __S.cfg.legStatsHistory.length]);
  eq(await win(), [null, [0, 51], [0, 0], 0], "all closed but 0:51 behind: not won");
  await tap("T20");
  eq(await win(), [0, [60, 51], [1, 0], 1], "T20 → 60:51: won");
  // The leg overlay covers the button, so the handler is called directly.
  await page.evaluate(() => { __C.undoCricket(); document.getElementById("leg-overlay").classList.remove("visible"); });
  eq(await win(), [null, [0, 51], [0, 0], 0], "undo of the winning dart: leg open again, no leg win");
  await tap("D20");
  eq(await win(), [null, [40, 51], [0, 0], 0], "D20 instead → 40:51: not won");
  await turnOf(1);
  await tap("Miss"); await page.click("#cr-next");
  await tap("20");
  eq(await win(), [0, [60, 51], [1, 0], 1], "next visit 20 → 60:51: won");
  await page.evaluate(() => document.getElementById("leg-overlay").classList.remove("visible"));

  // ── saved leg, win by player 1 with dart 3, second leg ──────────
  await start(2, { totalLegs: 3, legsToWin: 2, currentLeg: 1, legWins: [0, 0], legStatsHistory: [] });
  await page.evaluate(() => { window.__saved = []; });
  const P1 = [], P2 = [];
  for (const l of ["T20", "T19", "T18"]) P1.push([l, ...(await tap(l))]);
  await turnOf(1);
  for (const l of ["3", "Miss", "17"]) P2.push([l, ...(await tap(l))]);
  await turnOf(0);
  for (const l of ["T17", "T16", "T15"]) P1.push([l, ...(await tap(l))]);
  await turnOf(1);
  await tap("Miss"); await page.click("#cr-next");
  await turnOf(0);
  for (const l of ["6", "Bull", "Bull 25"]) P1.push([l, ...(await tap(l))]);
  await page.waitForFunction(() => __S.cr.winner === 0);
  await page.waitForTimeout(1000);
  s = await snap();
  eq([s.current, s.throws.length], [0, 3], "won by player 1 with dart 3: the finished leg does not advance");
  const doc = await page.evaluate(() => window.__saved[0]);
  // saved rounded; WebKit also rounds the pointer to whole pixels → up to 1.5 units
  const same = (sc, want) => sc.length === want.length && want.every(([l, x, y], i) => sc[i].l === l && Math.abs(sc[i].x - x) < 1.5 && Math.abs(sc[i].y - y) < 1.5 && sc[i].v === 2 && sc[i].leg === 1);
  check(same(doc.players[0].scatter, P1), `saved leg: ${doc.players[0].scatter.length} positions of player 1 with labels`);
  check(doc.players[1].scatter.length === 4 && same(doc.players[1].scatter.slice(0, 3), P2), "saved leg: player 2 incl. non-cricket number and miss");
  eq(doc.players.map((p) => p.cricketAvgMarks), [9, 0.5], "MPR unchanged by the display (closing marks per completed visit)");
  await page.evaluate(() => { document.getElementById("leg-overlay").classList.remove("visible"); __S.cfg.currentLeg = 2; __C.startCricket(1); });
  s = await snap();
  eq([s.current, s.markers.length, s.undo, await page.evaluate(() => __C.cricketLegThrows(0).length)], [1, 0, false, 0], "next leg: empty board, no undo into the finished leg");

  // ── consumers of the positions ──────────────────────────────────
  if (!touch) {
    const r = await page.evaluate(async (doc) => {
      const { computeScatterDrift, buildCoachPrompt } = await import("./js/coach.js");
      const g = { ...doc, playerIds: ["a", "b"] };
      const x01 = { ts: 1, mode: "501", playerIds: ["a"], players: [{ id: "a", avg3: 50, scatter: Array.from({ length: 6 }, () => ({ x: 210, y: 103, l: "T20", v: 2 })) }] };
      return { only: computeScatterDrift([g], "a"), mixed: computeScatterDrift([g, x01], "a"), alone: computeScatterDrift([x01], "a"), fn: typeof buildCoachPrompt };
    }, doc);
    eq([r.only, r.mixed], [null, r.alone], "coach drift: Cricket positions do not distort the X01 drift");
    const old = JSON.parse(JSON.stringify(doc)); old.ts -= 1000; delete old.matchId; delete old.legNumber; old.players.forEach((p) => { p.scatter = []; });
    const txt = await page.evaluate(async (docs) => {
      window.dartDB.loadStats = async () => docs; window.dartDB.loadCoopGames = async () => []; window.dartDB.loadCoachAnalyses = async () => [];
      __S.allPlayers = [{ id: "a", name: "Anna", stats: {} }, { id: "b", name: "Ben", stats: {} }];
      window.dartDB.loadPlayers = async () => __S.allPlayers;
      window.showScreen("setup");
      document.querySelector('[data-tab="statistiken"]').click();
      const t0 = Date.now();
      while (!document.getElementById("cr-leg-stats") && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 50));
      return { cr: document.getElementById("cr-leg-stats")?.textContent || "", adv: !!document.getElementById("scatter-board-a") };
    }, [doc, old]);
    check(txt.cr.includes("Anna"), "stats: old Cricket doc without positions and new doc render");
    check(!txt.adv, "stats: no empty X01 hit-pattern section for Cricket-only games");
  }
  check(!pageErrors.length, `no page errors (${pageErrors.join(" | ")})`);
  await ctx.close();
}

await suite(false);
await suite(true);
await browser.close();
if (failures.length) { console.log(`\n${failures.length} FAILURES`); process.exit(1); }
console.log("\ncricket input ok");
