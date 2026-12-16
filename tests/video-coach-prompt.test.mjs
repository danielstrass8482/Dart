/**
 * video-coach-prompt.test.mjs — video throw analysis: the grip is its own
 * point with an "only if visible" rule, and the frames are large enough.
 *
 *   1. buildVideoCoachPrompt (DE + EN, with and without drift data): grip
 *      point, grip honesty rule, grip hint; no exclusion of the finger grip.
 *   2. extractVideoFrames: 1920×1080 clip → 5 JPEG frames 1024 px wide,
 *      640×360 clip → stays 640 px (never upscaled).
 *
 * No Claude / Function calls: a blank page on the app's origin imports
 * js/coach.js directly. Fixtures: tests/fixtures/video-*.webm (VP8, 1 s).
 *
 * Usage: npm test -- --only=video-coach   (BROWSER=webkit for WebKit)
 */
import { chromium as _chromium, webkit } from "playwright";
const chromium = process.env.BROWSER === "webkit" ? { launch: (o = {}) => webkit.launch({ ...o, args: undefined }) } : _chromium;

const BASE = process.env.BASE || "http://localhost:8973";
const failures = [];
const check = (cond, msg) => { if (!cond) failures.push(msg); else console.log("  ok ", msg); };

const EXPECT = {
  de: {
    point: ["3. Griff (eigener Punkt)", "Finger am Barrel", "Schwerpunkt", "Griffspannung", "Spitzenrichtung", "bis zum Abwurf gleich bleibt"],
    rule: ["REGEL FÜR DEN GRIFF", "nur, wenn in mindestens einem Frame Finger UND Barrel klar erkennbar", "genau einen Satz", "keine Annahmen", "keine allgemeinen Griff-Tipps"],
    hint: ["Wenn der Griff nicht erkennbar ist", "Hand-/Schulterhöhe", "vollständig im Bild"],
    excluded: /Nicht bei Fingerführung/,
  },
  en: {
    point: ["3. Grip (separate point)", "fingers on the barrel", "centre of gravity", "grip tension", "tip direction", "from aiming to release"],
    rule: ["GRIP RULE", "only if fingers AND barrel are clearly recognisable in at least one frame", "exactly one sentence", "make no assumptions", "no generic grip tips"],
    hint: ["If the grip is not recognisable", "hand/shoulder height", "fully in frame"],
    excluded: /Not for finger grip/,
  },
};

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(`${BASE}/__blank`, (r) => r.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }));
  await page.goto(`${BASE}/__blank`);

  for (const [lang, exp] of Object.entries(EXPECT)) {
    const prompts = await page.evaluate(async (lang) => {
      const { buildVideoCoachPrompt } = await import("/js/coach.js");
      localStorage.setItem("dart_lang", lang);
      const drift = { topSegment: "T20", leftPct: 20, rightPct: 0, highPct: 0, lowPct: 0 };
      return [buildVideoCoachPrompt(5, null), buildVideoCoachPrompt(5, "501", drift)];
    }, lang);
    for (const [i, p] of prompts.entries()) {
      const tag = `${lang}${i ? " with drift" : ""}`;
      for (const k of ["point", "rule", "hint"]) {
        const missing = exp[k].filter((s) => !p.includes(s));
        check(!missing.length, `${tag}: grip ${k} in prompt${missing.length ? " – missing " + missing.join(" | ") : ""}`);
      }
      check(!exp.excluded.test(p), `${tag}: finger grip not excluded`);
    }
  }

  for (const [file, w, h] of [["video-1920x1080", 1024, 576], ["video-640x360", 640, 360]]) {
    const frames = await page.evaluate(async (file) => {
      const { extractVideoFrames } = await import("/js/coach.js");
      const video = document.createElement("video");
      video.muted = true; video.preload = "auto";
      video.src = URL.createObjectURL(await (await fetch(`/tests/fixtures/${file}.webm`)).blob());
      document.body.appendChild(video);
      await new Promise((ok, no) => { video.onloadeddata = ok; video.onerror = () => no(new Error("video failed to load")); });
      const out = await extractVideoFrames(video, 5);
      return Promise.all(out.map(async (b64) => {
        const img = new Image();
        img.src = "data:image/jpeg;base64," + b64;
        await img.decode();
        return { w: img.naturalWidth, h: img.naturalHeight, jpeg: b64.startsWith("/9j/") };
      }));
    }, file);
    check(frames.length === 5 && frames.every((f) => f.jpeg && f.w === w && f.h === h),
      `${file}: 5 JPEG frames ${w}×${h} (got ${frames.map((f) => `${f.w}×${f.h}`).join(", ")})`);
  }
  check(!errors.length, `no page errors ${errors.join(" | ")}`);
} finally {
  await browser.close();
}

if (failures.length) { console.error("FAILED:\n - " + failures.join("\n - ")); process.exit(1); }
console.log("video-coach-prompt: all assertions passed");
