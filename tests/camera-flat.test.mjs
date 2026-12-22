/**
 * camera-flat.test.mjs — camera autoscoring with mounting positions that are
 * realistic at home, on synthetic frames (tests/fixtures/camSynth.js):
 *   A  beside the board, flat (20/25/30° to the board face), lens 25–40 cm
 *      from the board's edge, phone upright; the same with the lens 30/40 cm
 *      from the bull (wider lens); a 720p phone
 *   B  above the board, looking down 35° / 45°
 *   C  2.5 m away with a narrow field of view (tele / zoom)
 * Per setup: calibration (taps ±1 px), setup check without red, exact-field
 * rate over 12 darts at random places inside their fields (3 per visit, 20 mm
 * of silver point visible, tilted up to ~12°), takeout after every visit.
 * The rates are printed as a table (report 012); target ≥ 90 %.
 * Also at 25°: second dart partly hidden (XFAIL allowed), one of two darts
 * pulled, camera moved, hand; edge-on (12°) → red.
 *
 * Usage: npm test -- --only=camera-flat   (BROWSER=webkit for WebKit)
 */
import { chromium, webkit } from "playwright";

const BASE = process.env.BASE || "http://localhost:8973";
const failures = [];
const check = (cond, msg) => { if (!cond) { failures.push(msg); console.log("  FAIL", msg); } else console.log("  ok ", msg); };

const UP = { w: 1080, h: 1920, hfov: 41 }, SIDE = { w: 1920, h: 1080, hfov: 67 }; // main lens ≈ 67° along the long side
const EDGE = 225; // mm, radius of the whole board
const SETUPS = [
  ["A 20°, 25 cm beside the edge", { ...UP, el: 20, az: 0, distMm: EDGE + 250 }],
  ["A 20°, 40 cm beside the edge", { ...UP, el: 20, az: 180, distMm: EDGE + 400 }],
  ["A 25°, 30 cm beside the edge", { ...UP, el: 25, az: 180, distMm: EDGE + 300 }],
  ["A 30°, 40 cm beside the edge", { ...UP, el: 30, az: 0, distMm: EDGE + 400 }],
  ["A 20°, 40 cm from the bull (79° lens)", { ...UP, hfov: 50, el: 20, az: 0, distMm: 400 }],
  ["A 25°, 30 cm from the bull (100° ultra-wide)", { ...UP, hfov: 68, el: 25, az: 0, distMm: 300 }],
  ["A 20°, 40 cm beside the edge, 720p", { w: 720, h: 1280, hfov: 41, el: 20, az: 0, distMm: EDGE + 400 }],
  ["B 35° from above", { ...SIDE, el: 35, az: -90, distMm: 600 }],
  ["B 45° from above", { ...SIDE, el: 45, az: -90, distMm: 600 }],
  ["C 2.5 m, 40°, tele (16°)", { ...SIDE, hfov: 16, el: 40, az: 0, distMm: 2500 }],
  ["C 2.5 m, 25°, 3× tele (25°)", { ...SIDE, hfov: 25, el: 25, az: 180, distMm: 2500 }],
];

const browser = await (process.env.BROWSER === "webkit" ? webkit : chromium).launch();
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(`${BASE}/tests/fixtures/cam-lab.html`);
await page.evaluate(async () => {
  window.V = await import("/js/camVision.js");
  window.S = await import("/tests/fixtures/camSynth.js");
  window.B = await import("/js/board.js?v=2");
  window.tex = S.boardTexture(1920);
  window.setup = (o) => {
    const cam = S.makeCamera(o), clean = S.renderBoard(cam, tex, 2);
    return { cam, clean, cal: V.calibrate(S.calibrationTaps(cam, V.CAL_POINTS, 1), cam.w, cam.h) };
  };
  /** Feeds n noisy copies (noise added to the detector's crop: much faster, slightly harder than on the full frame). */
  window.feeder = (d) => { let t = 0, seed = 1; return (img, n) => { const ev = [], c = d.crop(img); for (let i = 0; i < n; i++) ev.push(...d.processCrop(S.light(c, { seed: seed++ }), t += 100)); return ev; }; };
  window.runSetup = (o) => {
    const { cam, clean, cal } = setup(o);
    const chk = V.setupCheck(cal, [1, 2].map((s) => S.light(clean, { seed: s })), { procMs: 20, fps: 30 });
    const d = new V.DartDetector(cal), feed = feeder(d);
    let r = 9; const rnd = () => ((r = (r * 16807) % 2147483647) / 2147483647);
    const nums = [20, 15, 14, 1, 6, 17, 12, 4, 3, 8], rings = ["T", "D", "S", "SO", "T", "D", "S", "SO", "D", "T", "25", "Bull"];
    const rows = [], takeouts = [];
    let darts = [];
    feed(clean, 4);
    for (let i = 0; i < rings.length; i++) {
      const p = S.fieldPoint(nums[i % nums.length], rings[i], 0.15 + 0.7 * rnd(), 0.2 + 0.6 * rnd());
      darts.push({ tip: p, opts: { dir: [(rnd() - 0.5) * 0.24, -0.02 - 0.2 * rnd(), -1], pointMm: 20 } });
      feed(S.occlude(clean, { x: 0.5, y: 0.85, r: 0.12 }), 2); // arm/hand moving
      const ev = feed(S.drawDarts(clean, cam, darts), 5).filter((e) => e.type === "dart");
      rows.push({ exp: B.hitFromXY(p.x, p.y).label, got: ev.map((e) => e.label).join("+") || "none", conf: ev[0]?.conf, mm: ev[0] ? Math.hypot(ev[0].svgX - p.x, ev[0].svgY - p.y) / V.CAM_CONFIG.unitsPerMm : null });
      if (i % 3 === 2) { feed(S.occlude(clean, { x: 0.5, y: 0.5, r: 0.35 }), 3); takeouts.push(feed(clean, 5).map((e) => e.type).join("+")); darts = []; }
    }
    return { rows, takeouts, est: cal.pose.elevation, items: chk.items.map(({ id, level, value }) => ({ id, level, value })), worst: chk.worst };
  };
});

try {
  console.log("— mounting positions (12 darts each)");
  const table = [];
  for (const [name, o] of SETUPS) {
    const r = await page.evaluate((o) => runSetup(o), o);
    const ok = r.rows.filter((x) => x.got === x.exp).length, mm = r.rows.map((x) => x.mm).filter((v) => v != null).sort((a, b) => a - b);
    const val = (id) => r.items.find((i) => i.id === id)?.value;
    table.push(`${name.padEnd(46)} ${String(ok).padStart(2)}/${r.rows.length} ${String(Math.round(ok / r.rows.length * 100)).padStart(3)} %  median ${mm[mm.length >> 1].toFixed(1)} mm  board ${val("size")}  yellow: ${r.items.filter((i) => i.level === "yellow").map((i) => i.id).join(",") || "–"}`);
    check(Math.abs(r.est - o.el) < 1.5, `${name}: angle estimated ${r.est.toFixed(1)}°, calibration ${val("calib")}`);
    check(r.worst !== "red", `${name}: setup check without red (${r.worst})`);
    const miss = r.rows.filter((x) => x.got !== x.exp).map((x) => `${x.exp}→${x.got} (conf ${x.conf}, ${x.mm?.toFixed(0)} mm)`).join(", ");
    check(ok / r.rows.length >= 0.9, `${name}: ${ok}/${r.rows.length} exact${miss ? " — missed " + miss : ""}`);
    check(r.takeouts.every((x) => x === "takeout"), `${name}: takeout after every visit (${r.takeouts.join(",")})`);
  }
  console.log("\n  " + table.join("\n  ") + "\n");

  console.log("— special cases at 25° beside the board");
  const sp = await page.evaluate((o) => {
    const { cam, clean, cal } = setup(o), out = { hidden: [] };
    const dart = (p) => ({ tip: p, opts: { pointMm: 20 } });
    const first = S.fieldPoint(20, "T");
    const run = (name, p2) => {
      const d = new V.DartDetector(cal), feed = feeder(d);
      feed(clean, 4);
      const a = S.drawDarts(clean, cam, [dart(first)]);
      feed(S.occlude(clean, { x: 0.5, y: 0.85, r: 0.12 }), 2); feed(a, 5);
      feed(S.occlude(a, { x: 0.5, y: 0.85, r: 0.12 }), 2);
      const e = feed(S.drawDarts(clean, cam, [dart(first), dart(p2)]), 5).find((x) => x.type === "dart");
      out.hidden.push({ name, exp: B.hitFromXY(p2.x, p2.y).label, got: e?.label || "none", conf: e?.conf });
      return { d, feed, a };
    };
    // camera on the left (180°): larger x = further away = behind the first dart
    run("2nd dart 12 mm behind the 1st, 3 mm lower", { x: first.x + 13, y: first.y + 3 });
    run("2nd dart 25 mm behind the 1st, 2 mm higher", { x: first.x + 27, y: first.y - 2 });
    const { feed, a } = run("2nd dart in front of the 1st", { x: first.x - 14, y: first.y + 2 });
    out.pulled = feed(a, 5).map((e) => e.type); // the 2nd dart is pulled, the 1st stays
    out.rest = feed(clean, 5).map((e) => e.type);
    const d2 = new V.DartDetector(cal), f2 = feeder(d2);
    f2(clean, 4);
    const moved = S.renderBoard(S.makeCamera({ ...o, shift: { x: 5, y: 1 } }), tex, 2);
    out.moved = f2(moved, 30).map((e) => e.type + ":" + e.reason); out.drift = d2.lastDriftMm;
    const d3 = new V.DartDetector(cal), f3 = feeder(d3);
    f3(clean, 4);
    out.wobble = f3(S.renderBoard(S.makeCamera({ ...o, shift: { x: 0.6, y: 0.3 } }), tex, 2), 30).map((e) => e.type);
    out.hand = f3(S.occlude(clean, { x: 0.5, y: 0.5, r: 0.35 }), 6).map((e) => e.type);
    const edge = setup({ ...o, el: 12 });
    out.edge = V.setupCheck(edge.cal, [S.light(edge.clean, { seed: 1 }), S.light(edge.clean, { seed: 2 })]).items.find((i) => i.id === "angle");
    const fifteen = V.calibrate(S.calibrationTaps(S.makeCamera({ ...o, el: 17 }), V.CAL_POINTS, 0), o.w, o.h);
    out.seventeen = V.setupCheck(fifteen, [S.light(clean, {}), S.light(clean, {})]).items.find((i) => i.id === "angle");
    return out;
  }, SETUPS[2][1]);
  for (const h of sp.hidden) console.log(`  ${h.got === h.exp ? "ok   " : "XFAIL"} ${h.name}: expected ${h.exp}, got ${h.got} (conf ${h.conf})`);
  check(!sp.pulled.includes("dart") && sp.rest.join() === "takeout", `one of two darts pulled → no new dart, then takeout (${sp.pulled.join() || "–"} / ${sp.rest.join()})`);
  check(sp.moved.includes("paused:moved") && !sp.moved.some((e) => e.startsWith("dart")), `camera moved 5 px → paused:moved (${sp.moved.join()}, ${sp.drift?.toFixed(1)} mm on the board)`);
  check(!sp.wobble.length, `0.7 px wobble → nothing (${sp.wobble.join() || "–"})`);
  check(!sp.hand.includes("dart"), "person in front → no dart");
  check(sp.edge.level === "red" && sp.edge.hint === "cam_hint_angle_edge", `12° → angle red (${sp.edge.value})`);
  check(sp.seventeen.level === "yellow" && sp.seventeen.hint === "cam_hint_angle_flat", `17° → angle yellow with the test-round hint (${sp.seventeen.value})`);
  check(!errors.length, `no page errors ${errors.join(" | ")}`);
} finally {
  await browser.close();
}
if (failures.length) { console.error(`\n${failures.length} failed:\n  ` + failures.join("\n  ")); process.exit(1); }
console.log("\ncamera-flat: all passed");
