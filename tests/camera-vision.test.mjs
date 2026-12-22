/**
 * camera-vision.test.mjs — camera autoscoring image processing on synthetic
 * frames (tests/fixtures/camSynth.js: rendered board, perspective camera,
 * 3-D dart, lighting + noise; no real photos).
 *
 *   - calibration: homography from 5 taps (±1 px), camera angle estimate
 *   - detection through the real state machine (frames with noise, a hand
 *     moving in between, stable again): 4 camera setups × 10 fields → exact
 *     field; dart near a wire and a dart partly covering an earlier one are
 *     reported (expected failures allowed, printed as XFAIL)
 *   - takeout, person in front of the board / light change (no dart), drift
 *     during play (camera moved → paused, light → paused)
 *   - setup check: cut off / too small → red, blurred → red, dark → red,
 *     overexposed → red, shifted frames → stability red, edge-on → red,
 *     ultra-wide → yellow, good frame → all green
 *   - accuracy aggregation of the stats view
 *
 * Usage: npm test -- --only=camera-vision   (BROWSER=webkit for WebKit)
 */
import { chromium, webkit } from "playwright";

const BASE = process.env.BASE || "http://localhost:8973";
const failures = [];
const check = (cond, msg) => { if (!cond) { failures.push(msg); console.log("  FAIL", msg); } else console.log("  ok ", msg); };

const browser = await (process.env.BROWSER === "webkit" ? webkit : chromium).launch();
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(`${BASE}/tests/fixtures/cam-lab.html`);
await page.evaluate(async () => {
  window.V = await import("/js/camVision.js");
  window.S = await import("/tests/fixtures/camSynth.js");
  window.B = await import("/js/board.js?v=2");
  window.tex = S.boardTexture(960);
  /** Camera + clean empty frame + calibration from jittered taps. */
  window.setup = (o = {}) => {
    const cam = S.makeCamera({ w: 1280, h: 720, ...o });
    const clean = S.renderBoard(cam, tex);
    const cal = V.calibrate(S.calibrationTaps(cam, V.CAL_POINTS, o.jitter ?? 1), cam.w, cam.h);
    return { cam, clean, cal };
  };
  /** Feeds n noisy copies of img through the detector; returns the events. */
  window.feeder = (det) => { let t = 0, seed = 1; return (img, n) => { const ev = []; for (let i = 0; i < n; i++) ev.push(...det.processFrame(S.light(img, { seed: seed++ }), t += 100)); return ev; }; };
});

try {
  // ── Calibration ────────────────────────────────────────────────────
  console.log("— calibration");
  const cal = await page.evaluate(() => [55, 65, 75].map((el) => {
    const { cam, cal } = setup({ el, az: -60 });
    const p = V.applyH(cal.toBoard, ...Object.values(cam.boardToImage(B.CX + 100, B.CY + 50)).slice(0, 2));
    return { el, est: cal.pose.elevation, errU: Math.hypot(p.x - B.CX - 100, p.y - B.CY - 50), bull: cal.bullErrMm };
  }));
  for (const c of cal) {
    check(Math.abs(c.est - c.el) < 2.5, `angle ${c.el}° estimated as ${c.est.toFixed(1)}°`);
    check(c.errU / (184 / 170) < 1.5 && c.bull < 3, `homography error ${(c.errU / (184 / 170)).toFixed(2)} mm, bull check ${c.bull.toFixed(2)} mm (taps ±1 px)`);
  }

  // ── Detection through the state machine ────────────────────────────
  console.log("— detection (4 setups × 10 fields, hand passes in front between darts)");
  const det = await page.evaluate(() => {
    const fields = [[20, "T"], [16, "D"], [0, "Bull"], [5, "S"], [19, "T"], [3, "D"], [11, "S"], [0, "25"], [6, "SO"], [14, "D"]];
    const out = [];
    for (const o of [{ el: 65, az: 0 }, { el: 55, az: -90 }, { el: 60, az: -45, w: 1920, h: 1080 }, { el: 70, az: 200 }]) {
      const { cam, clean, cal } = setup(o);
      const d = new V.DartDetector(cal), feed = feeder(d);
      feed(clean, 4);
      let img = clean, n = 0;
      for (const [num, ring] of fields) {
        const p = S.fieldPoint(num, ring);
        const exp = B.hitFromXY(p.x, p.y).label;
        const after = S.drawDart(img, cam, p, { dir: [((n * 37) % 7 - 3) * 0.04, -0.15, -1] });
        feed(S.occlude(img, { x: 0.5, y: 0.85, r: 0.12 }), 2);       // arm/hand moving
        const ev = feed(after, 5);
        const darts = ev.filter((e) => e.type === "dart");
        out.push({ setup: `${o.el}°/${o.az}°${o.w ? " 1080p" : ""}`, exp, got: darts.map((e) => e.label).join(",") || "none", conf: darts[0]?.conf, errMm: darts[0] ? Math.hypot(darts[0].svgX - p.x, darts[0].svgY - p.y) / (184 / 170) : null });
        img = after; n++;
        if (n % 3 === 0) { // pull the darts: person in front, then the empty board again
          feed(S.occlude(img, { x: 0.5, y: 0.5, r: 0.35 }), 3);
          const t = feed(clean, 5);
          out.push({ takeout: t.map((e) => e.type).join(",") });
          img = clean;
        }
      }
    }
    return out;
  });
  const dartRows = det.filter((r) => r.exp);
  for (const r of dartRows) check(r.got === r.exp, `${r.setup} ${r.exp} → ${r.got} (conf ${r.conf}, tip error ${r.errMm?.toFixed(1)} mm)`);
  const takeouts = det.filter((r) => r.takeout != null);
  check(takeouts.every((r) => r.takeout === "takeout"), `takeout after every 3 darts detected, nothing else (${takeouts.map((r) => r.takeout).join(" | ")})`);
  const exact = dartRows.filter((r) => r.got === r.exp).length;
  console.log(`  detection: ${exact}/${dartRows.length} exact, mean tip error ${(dartRows.reduce((a, r) => a + (r.errMm || 0), 0) / dartRows.length).toFixed(1)} mm`);

  // ── Hard cases (reported; expected failures allowed) ──────────────
  console.log("— hard cases (XFAIL allowed)");
  const hard = await page.evaluate(() => {
    const { cam, clean, cal } = setup({ el: 62, az: -60 });
    const res = [];
    const one = (name, before, after, exp) => {
      const d = new V.DartDetector(cal), feed = feeder(d);
      feed(before, 4); d.darts = before === clean ? 0 : 1;
      feed(S.occlude(before, { x: 0.5, y: 0.85, r: 0.12 }), 2);
      const e = feed(after, 5).find((x) => x.type === "dart");
      res.push({ name, exp, got: e?.label || "none", conf: e?.conf });
    };
    for (const [name, across] of [["wire 20|1, 1 mm", 0.03], ["wire 20|1, 3 mm", 0.09]]) {
      const p = S.fieldPoint(20, "S", across, 0.5);
      one(name, clean, S.drawDart(clean, cam, p), B.hitFromXY(p.x, p.y).label);
    }
    const p1 = S.fieldPoint(20, "T"), a1 = S.drawDart(clean, cam, p1);
    const p2 = { x: p1.x + 2, y: p1.y + 7 }; // just in front of the first dart → partly covered by it
    one("2nd dart partly behind the 1st", a1, S.drawDart(a1, cam, p2), B.hitFromXY(p2.x, p2.y).label);
    const p3 = { x: p1.x - 3, y: p1.y - 9 };
    one("2nd dart partly covering the 1st", a1, S.drawDart(S.drawDart(clean, cam, p3), cam, p1), B.hitFromXY(p3.x, p3.y).label);
    const p4 = S.fieldPoint(13, "S");
    one("dart with a hard shadow", clean, S.drawDart(clean, cam, p4, { shadow: true }), B.hitFromXY(p4.x, p4.y).label);
    return res;
  });
  for (const h of hard) console.log(`  ${h.got === h.exp ? "ok   " : "XFAIL"} ${h.name}: expected ${h.exp}, got ${h.got} (conf ${h.conf})`);

  // ── No dart from big changes; drift / light during play ────────────
  console.log("— global changes, drift, light");
  const glob = await page.evaluate(() => {
    const { cam, clean, cal } = setup({ el: 62, az: -60 });
    const d = new V.DartDetector(cal), feed = feeder(d), r = {};
    feed(clean, 4);
    r.person = feed(S.occlude(clean, { x: 0.55, y: 0.5, r: 0.3 }), 8).map((e) => e.type);     // stands in front > rebase time
    r.back = feed(clean, 6).map((e) => e.type);
    r.dimmer = feed(S.light(clean, { gain: 0.8, noise: 0 }), 6).map((e) => e.type);            // 20 % darker: no dart, no pause
    const d2 = new V.DartDetector(cal), f2 = feeder(d2);
    f2(clean, 4);
    r.light = f2(S.light(clean, { gain: 0.45, noise: 0 }), 30).map((e) => e.type + (e.reason ? ":" + e.reason : ""));
    const d3 = new V.DartDetector(cal), f3 = feeder(d3);
    f3(clean, 4);
    const moved = S.renderBoard(S.makeCamera({ w: 1280, h: 720, el: 62, az: -60, shift: { x: 7, y: 3 } }), tex);
    r.moved = f3(moved, 30).map((e) => e.type + (e.reason ? ":" + e.reason : ""));
    r.drift = d3.lastDriftMm;
    // after the pause no suggestions until recalibration
    r.afterMoved = f3(S.drawDart(moved, cam, S.fieldPoint(20, "T")), 6).filter((e) => e.type === "dart").length;
    const d4 = new V.DartDetector(cal), f4 = feeder(d4);
    f4(clean, 4);
    const tiny = S.renderBoard(S.makeCamera({ w: 1280, h: 720, el: 62, az: -60, shift: { x: 0.6, y: 0 } }), tex);
    r.tinyShift = f4(tiny, 30).map((e) => e.type + (e.reason ? ":" + e.reason : ""));
    return r;
  });
  check(!glob.person.includes("dart") && !glob.back.includes("dart"), `person in front of the board → no dart (${glob.person.join(",") || "–"} / ${glob.back.join(",") || "–"})`);
  check(!glob.dimmer.length, `20 % less light → nothing (${glob.dimmer.join(",") || "–"})`);
  check(glob.light.includes("paused:light") && !glob.light.some((e) => e.startsWith("dart")), `light −55 % → paused:light (${glob.light.join(",")})`);
  check(glob.moved.includes("paused:moved") && !glob.moved.some((e) => e.startsWith("dart")), `camera moved 7 px → paused:moved (${glob.moved.join(",")}, drift ${glob.drift?.toFixed(1)} mm)`);
  check(glob.afterMoved === 0, "no suggestions while paused");
  check(!glob.tinyShift.length, `0.6 px wobble → no pause (${glob.tinyShift.join(",") || "–"})`);

  // ── Setup check ────────────────────────────────────────────────────
  console.log("— setup check");
  const sc = await page.evaluate(() => {
    const lv = (r) => Object.fromEntries(r.items.map((i) => [i.id, i.level]));
    const frames = (img, o = {}) => [1, 2, 3].map((s) => S.light(img, { seed: s, ...o }));
    const out = {};
    const good = setup({ el: 65, az: -60, w: 1920, h: 1080 });
    const g = V.setupCheck(good.cal, frames(good.clean), { procMs: 15, fps: 30 });
    out.good = { worst: g.worst, items: g.items.map((i) => `${i.id}=${i.value}`).join(" "), levels: lv(g) };
    const cut = setup({ el: 65, az: -60, aim: { x: -160, y: 210 } });
    out.cut = lv(V.setupCheck(cut.cal, frames(cut.clean)));
    const small = setup({ el: 65, az: -60, distMm: 3000 });
    out.small = lv(V.setupCheck(small.cal, frames(small.clean)));
    const base = setup({ el: 65, az: -60, distMm: 520 });
    out.blur = lv(V.setupCheck(base.cal, frames(base.clean).map((f) => S.blur(f, 3, 2))));
    out.dark = lv(V.setupCheck(base.cal, frames(base.clean, { gain: 0.18 })));
    out.over = lv(V.setupCheck(base.cal, frames(base.clean, { gain: 1.6, offset: 40 })));
    out.uneven = lv(V.setupCheck(base.cal, frames(base.clean, { gradient: 3 })));
    const wob = [0, 1, 2, 3].map((k) => S.light(S.renderBoard(S.makeCamera({ w: 1280, h: 720, el: 65, az: -60, distMm: 520, shift: { x: 2 * k, y: k } }), tex), { seed: k }));
    out.wobble = lv(V.setupCheck(base.cal, wob));
    const flat = setup({ el: 12, az: -60, distMm: 520 });
    out.flat = lv(V.setupCheck(flat.cal, frames(flat.clean)));
    const front = setup({ el: 86, az: -60, distMm: 520 });
    out.front = lv(V.setupCheck(front.cal, frames(front.clean)));
    const wide = setup({ el: 60, az: -60, hfov: 110, distMm: 330 });
    out.wide = lv(V.setupCheck(wide.cal, frames(wide.clean)));
    const sloppy = setup({ el: 65, az: -60, distMm: 520, jitter: 0 });
    const off = (dx, dy) => V.calibrate(S.calibrationTaps(sloppy.cam, V.CAL_POINTS, 0).map((p, i) => (i === 1 ? { x: p.x + dx, y: p.y + dy } : p)), 1280, 720);
    out.sloppy = lv(V.setupCheck(off(14, -9), frames(sloppy.clean)));
    out.wrong = lv(V.setupCheck(off(26, -16), frames(sloppy.clean)));
    out.slow = lv(V.setupCheck(base.cal, frames(base.clean), { procMs: 200, fps: 8 }));
    return out;
  });
  console.log(`  good frame: ${sc.good.items}`);
  check(sc.good.worst === "green", `good setup (1080p, 65°) → all green (${JSON.stringify(sc.good.levels)})`);
  check(sc.cut.frame === "red", `board cut off → frame red (${sc.cut.frame})`);
  check(sc.small.size === "red", `board too small → size red (${sc.small.size})`);
  check(sc.blur.sharp === "red", `blurred → sharpness red (${sc.blur.sharp})`);
  check(sc.dark.bright === "red", `dark → brightness red (${sc.dark.bright}, contrast ${sc.dark.contrast})`);
  check(sc.over.glare === "red", `overexposed → glare red (${sc.over.glare}, brightness ${sc.over.bright})`);
  check(sc.uneven.even !== "green", `uneven light → evenness ${sc.uneven.even}`);
  check(sc.wobble.stable === "red", `shifted frames → stability red (${sc.wobble.stable})`);
  check(sc.flat.angle === "red", `12° edge-on → angle red (${sc.flat.angle})`);
  check(sc.front.angle === "yellow", `86° frontal → angle yellow (${sc.front.angle})`);
  check(sc.wide.lens === "yellow", `ultra-wide (110°) → lens yellow (${sc.wide.lens})`);
  check(sc.sloppy.calib !== "green", `one calibration tap 17 px (≈ 9 mm) off → calibration ${sc.sloppy.calib}`);
  check(sc.wrong.calib === "red", `one calibration tap 30 px (≈ 16 mm) off → calibration red (${sc.wrong.calib})`);
  check(sc.slow.speed === "yellow", `slow phone → speed yellow (${sc.slow.speed})`);

  // ── Accuracy aggregation ───────────────────────────────────────────
  console.log("— accuracy view aggregation");
  const acc = await page.evaluate(async () => {
    const { cameraAccuracy } = await import("/js/camStats.js");
    const s = (sessionId, sugg, fin, outcome, extra = {}) => ({ sessionId, ts: 1000, outcome, suggestion: sugg ? { label: sugg, svgX: 1, svgY: 1 } : null, final: fin ? { label: fin, svgX: 2, svgY: 2 } : null, ...extra });
    return cameraAccuracy([
      s("a", "T20", "T20", "accepted"), s("a", "T20", "20", "corrected"), s("a", "D16", "D8", "corrected"),
      s("a", null, "5", "manual"), s("a", "T5", "T5", "manual"), s("a", "T1", null, "dismissed"), s("a", "T20", "1", "corrected", { undone: true }),
      s("b", "Bull", "Bull 25", "corrected"),
    ]);
  });
  const a = acc.sessions.find((r) => r.id === "a"), b = acc.sessions.find((r) => r.id === "b");
  check(a.darts === 5 && a.sugg === 4 && a.exact === 2 && a.number === 3 && a.ring === 3, `session a: 5 darts, 4 suggestions, exact 2, number 3, ring 3 (${JSON.stringify(a)})`);
  check(a.accepted === 1 && a.corrected === 2 && a.manual === 2, "session a: accepted/corrected/manual = 1/2/2");
  check(b.exact === 0 && b.number === 1 && b.ring === 0 && acc.total.darts === 6 && acc.wrong.length === 3, `Bull vs 25: number right, ring wrong; total 6 darts, 3 corrections on the map`);
  check(!errors.length, `no page errors ${errors.join(" | ")}`);
} finally {
  await browser.close();
}
if (failures.length) { console.error(`\n${failures.length} failed:\n  ` + failures.join("\n  ")); process.exit(1); }
console.log("\ncamera-vision: all passed");
