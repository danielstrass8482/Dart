/**
 * camVision.js — camera autoscoring, classic image processing (no ML, no
 * external library): homography camera → board plane, setup check metrics,
 * and the dart detector (before/after difference of a fixed camera).
 *
 * Runs on the phone (camera.html, js/cameraRemote.js) and in the offline
 * tests (tests/camera-vision.test.mjs). Pure functions on RGBA pixel arrays
 * ({data, width, height} like ImageData) — no DOM needed.
 *
 * Coordinates:
 *   - "board" = the SVG coordinate system of js/board.js (CX=CY=210, outer
 *     double ring R.dblOut=184), so a detected hit can be drawn and scored by
 *     the existing throw input (hitFromXY).
 *   - "image" = pixels of the delivered camera frame (full resolution).
 *   - "proc"  = the downscaled region of interest the detector works on.
 *
 * Why plain JS instead of OpenCV.js: OpenCV.js is ~8–10 MB of WebAssembly
 * (slow first load on a phone over mobile data, extra cache), while the few
 * operations needed here (4-point homography, frame difference, connected
 * components, PCA) are a few hundred lines and run in ~5–20 ms per frame on a
 * ~500 px region (measured in the setup check, criterion "Rechenzeit").
 */
import { hitFromXY, CX, CY, R, SECTORS } from "./board.js?v=2";

// ── Configuration (first guesses, see report 008; all in one place) ──────────
export const CAM_CONFIG = {
  /** Board units per mm: outer edge of the double ring = radius 170 mm (R.dblOut = 184 units). */
  unitsPerMm: R.dblOut / 170,
  /** Requested camera resolution (getUserMedia ideal); min. acceptable shorter side. */
  request: { width: 1920, height: 1080 },
  minShortSide: 720,
  setup: {
    marginYellow: 0.05,          // ring + calibration points ≥ 5 % inside every frame edge
    sizeRedPx: 400,              // outer double ring Ø in delivered pixels (largest extent)
    sizeYellowPx: 600,
    angleGreen: [50, 80],        // camera elevation over the board face (90° = straight in front)
    angleYellow: [35, 88],       // outside → red (below) / yellow-red (above: in the flight path)
    fovYellowDeg: 90,            // estimated horizontal field of view above this → probably ultra-wide lens
    calibYellowMm: 3,            // calibration accuracy: max(5th tap (bull) vs. position predicted by the 4 ring taps,
    calibRedMm: 6,               //   projected outer double ring vs. its edge in the picture (gridFit, 90th percentile))
    sharpRed: 0.16,              // edge sharpness (see sharpness()): crisp ≈ 0.5, defocused ≈ 0.13
    sharpYellow: 0.25,
    brightRed: [35, 225],        // mean gray of the board
    brightYellow: [60, 200],
    contrastRed: 25,             // mean(cream segments) − mean(black segments)
    contrastYellow: 50,
    overRed: 0.06, overYellow: 0.015,     // share of board pixels ≥ 250
    underRed: 0.45, underYellow: 0.2,     // share of board pixels ≤ 10
    evenRed: 0.45, evenYellow: 0.7,       // darkest / brightest cream segment
    stableRedMm: 2, stableYellowMm: 0.8,  // max. board movement during the check
    checkSeconds: 6,
    procMsYellow: 120,           // detector time per frame on this phone
    fpsYellow: 12,               // delivered camera frame rate
  },
  detect: {
    procBoardPx: 420,            // the board's largest extent in the processing image
    roiMargin: 0.45,             // region of interest = board bbox + this × board size per side (flights stick out)
    motionThreshold: 28,         // per-pixel change (max RGB channel) that counts as motion
    motionFrac: 0.0015,          // more changed pixels than this share of the ROI = "moving"
    stableFrames: 3,             // frames in a row without motion before a change is evaluated
    diffThreshold: 30,           // before/after difference that belongs to the dart mask
    edgeTolerance: 0.5,          // + this × local contrast of the before-image (sub-pixel vibration on wires/edges)
    minDartMm2: 120,             // dart blob area (in board mm², projected) — smaller = noise
    maxDartMm2: 9000,            // larger single blob = not a dart (hand, shadow)
    globalMm2: 14000,            // changed area above this = person/light, never a dart
    takeoutMm2: 160,             // board this close to the empty reference = darts pulled out
    gapMm: 26,                   // pieces of one dart closer than this are merged (shaft without contrast)
    minElongation: 2.2,          // blob major/minor axis below this → low confidence
    borderLowMm: 1.5,            // tip this close to a wire → confidence × 0.5
    driftYellowMm: 1.5,          // monitoring during play: camera moved against calibration
    driftRedMm: 3,
    lightChange: 0.3,            // |mean brightness / calibration − 1| above this = light changed
    monitorEveryMs: 2000,
    rebaseMs: 4000,              // board changed globally and stays changed this long → new before-image
  },
  sample: { maxSide: 1024, quality: 0.85 },
};

// ── Calibration points ────────────────────────────────────────────────────────
// Outer edge of the double ring on four sector boundaries, 90° apart, plus the
// bull as a check point. Boundary between sector index i-1 and i is at
// sectorAngle(i) = -99° + 18°·i.
const boundary = (i) => (-99 + 18 * i) * Math.PI / 180;
const onRing = (i) => ({ x: CX + R.dblOut * Math.cos(boundary(i)), y: CY + R.dblOut * Math.sin(boundary(i)) });
export const CAL_POINTS = [
  { id: "20|1", a: SECTORS[0], b: SECTORS[1], ...onRing(1) },
  { id: "6|10", a: SECTORS[5], b: SECTORS[6], ...onRing(6) },
  { id: "3|19", a: SECTORS[10], b: SECTORS[11], ...onRing(11) },
  { id: "11|14", a: SECTORS[15], b: SECTORS[16], ...onRing(16) },
  { id: "bull", x: CX, y: CY, check: true },
];

// ── Linear algebra ────────────────────────────────────────────────────────────
function solveLinear(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

/** Homography (row-major 9 numbers, h33 = 1) mapping src[i] → dst[i]; ≥ 4 points (least squares). */
export function solveHomography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < src.length; i++) {
    const { x, y } = src[i], { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  let h;
  if (A.length === 8) h = solveLinear(A, b);
  else { // normal equations
    const AtA = Array.from({ length: 8 }, () => Array(8).fill(0)), Atb = Array(8).fill(0);
    for (let r = 0; r < A.length; r++) for (let i = 0; i < 8; i++) { Atb[i] += A[r][i] * b[r]; for (let j = 0; j < 8; j++) AtA[i][j] += A[r][i] * A[r][j]; }
    h = solveLinear(AtA, Atb);
  }
  return h ? [...h, 1] : null;
}

export function applyH(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return { x: (H[0] * x + H[1] * y + H[2]) / w, y: (H[3] * x + H[4] * y + H[5]) / w };
}

export function invertH(H) {
  const [a, b, c, d, e, f, g, h, i] = H;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-15) return null;
  const inv = [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map((v) => v / det);
  return inv.map((v) => v / inv[8]);
}

const mul3 = (A, B) => [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c]));
export const scaleH = (H, s) => mul3([s, 0, 0, 0, s, 0, 0, 0, 1], H); // image → image·s

/**
 * Calibration from tapped image points (same order as CAL_POINTS; the 5th
 * = bull check point is optional). Returns img→board and board→img
 * homographies, the bull check error in mm and the camera pose estimate.
 */
export function calibrate(imgPts, frameW, frameH) {
  const ring = CAL_POINTS.slice(0, 4);
  const toBoard = solveHomography(imgPts.slice(0, 4), ring);
  const toImg = toBoard && invertH(toBoard);
  if (!toImg) return null;
  let bullErrMm = null;
  if (imgPts[4]) {
    const p = applyH(toBoard, imgPts[4].x, imgPts[4].y);
    bullErrMm = Math.hypot(p.x - CX, p.y - CY) / CAM_CONFIG.unitsPerMm;
  }
  return { toBoard, toImg, frameW, frameH, points: imgPts.map((p) => ({ x: p.x, y: p.y })), bullErrMm, pose: estimatePose(toImg, frameW, frameH) };
}

/**
 * Camera pose from the board→image homography with square pixels and the
 * principal point in the frame centre. The focal length is estimated from
 * the homography (orthogonality + equal norm of the rotation columns); if
 * that is ill-conditioned (nearly frontal view) a typical phone main lens
 * (hFOV ≈ 67°) is assumed.
 * elevation: angle between the board face and the line board centre → camera
 * (90° = straight in front). vanish: image point all board normals run to.
 */
export function estimatePose(toImg, w, h) {
  const cx = w / 2, cy = h / 2;
  // board origin at the bull, principal point at the origin
  const Hc = mul3([1, 0, -cx, 0, 1, -cy, 0, 0, 1], mul3(toImg, [1, 0, CX, 0, 1, CY, 0, 0, 1]));
  const [h11, h12, h13, h21, h22, h23, h31, h32, h33] = Hc;
  const ests = [];
  const d1 = h31 * h32;
  if (Math.abs(d1) > 1e-14) ests.push({ f2: -(h11 * h12 + h21 * h22) / d1, wgt: Math.abs(d1) });
  const d2 = h31 * h31 - h32 * h32;
  if (Math.abs(d2) > 1e-14) ests.push({ f2: (h12 * h12 + h22 * h22 - h11 * h11 - h21 * h21) / d2, wgt: Math.abs(d2) });
  const fDefault = (Math.max(w, h) / 2) / Math.tan(33.5 * Math.PI / 180);
  let f = fDefault, fEstimated = false;
  const good = ests.filter((e) => e.f2 > 0).map((e) => ({ f: Math.sqrt(e.f2), wgt: e.wgt })).filter((e) => e.f > 0.2 * Math.max(w, h) && e.f < 5 * Math.max(w, h));
  // conditioning: perspective terms must be noticeable (not a frontal view)
  const persp = Math.hypot(h31, h32) * R.dblOut / Math.abs(h33);
  if (good.length && persp > 0.03) {
    f = good.reduce((a, e) => a + e.f * e.wgt, 0) / good.reduce((a, e) => a + e.wgt, 0);
    fEstimated = true;
  }
  const r1 = [h11 / f, h21 / f, h31], r2 = [h12 / f, h22 / f, h32];
  const n1 = Math.hypot(...r1), n2 = Math.hypot(...r2), lam = 2 / (n1 + n2);
  const a = r1.map((v) => v / n1), b = r2.map((v) => v / n2);
  const n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const t = [h13 / f * lam, h23 / f * lam, h33 * lam];
  const tn = Math.hypot(...t);
  const elevation = Math.asin(Math.min(1, Math.abs(n[0] * t[0] + n[1] * t[1] + n[2] * t[2]) / tn)) * 180 / Math.PI;
  const vanish = Math.abs(n[2]) > 1e-6 ? { x: f * n[0] / n[2] + cx, y: f * n[1] / n[2] + cy } : null;
  return { f, fEstimated, hfovDeg: 2 * Math.atan(w / 2 / f) * 180 / Math.PI, elevation, vanish, normalDir: { x: n[0], y: n[1] } };
}

// ── Board outline in the image ────────────────────────────────────────────────
export function ringInImage(toImg, r = R.dblOut, n = 72) {
  const pts = [];
  for (let i = 0; i < n; i++) { const a = i / n * 2 * Math.PI; pts.push(applyH(toImg, CX + r * Math.cos(a), CY + r * Math.sin(a))); }
  return pts;
}
export function bbox(pts) {
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}
/** Largest distance across the projected outer double ring (pixels). */
export function ringDiameter(toImg) {
  const p = ringInImage(toImg, R.dblOut, 72);
  let m = 0, mn = Infinity;
  for (let i = 0; i < 36; i++) { const d = Math.hypot(p[i].x - p[i + 36].x, p[i].y - p[i + 36].y); m = Math.max(m, d); mn = Math.min(mn, d); }
  return { major: m, minor: mn };
}
/** Line segments of the segment grid (rings + sector wires) in image coordinates, for overlays. */
export function gridLines(toImg) {
  const lines = [];
  for (const r of [R.bull, R.bull25, R.triIn, R.triOut, R.dblIn, R.dblOut]) lines.push(ringInImage(toImg, r, r < 30 ? 24 : 90).concat([]));
  for (let i = 0; i < 20; i++) {
    const a = boundary(i), seg = [];
    for (const r of [R.bull25, R.dblOut]) seg.push(applyH(toImg, CX + r * Math.cos(a), CY + r * Math.sin(a)));
    lines.push(seg);
  }
  return lines; // rings: closed polylines (first 6), wires: 2-point lines
}

// ── Pixel helpers ─────────────────────────────────────────────────────────────
export function toGray(img) {
  const { data, width, height } = img, g = new Uint8Array(width * height);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
  return g;
}
function sampleGray(img, x, y) {
  const xi = Math.round(x), yi = Math.round(y);
  if (xi < 0 || yi < 0 || xi >= img.width || yi >= img.height) return -1;
  const i = (yi * img.width + xi) * 4, d = img.data;
  return (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
}

/**
 * Region of an RGBA image scaled by s ≤ 1 with area averaging (like the
 * browser's drawImage on the phone; nearest-neighbour would alias sub-pixel
 * movement into fake changes).
 */
export function cropScale(img, roi, s) {
  const w = Math.max(1, Math.round((roi.x1 - roi.x0) * s)), h = Math.max(1, Math.round((roi.y1 - roi.y0) * s));
  const out = new Uint8ClampedArray(w * h * 4), src = img.data, W = img.width, Hh = img.height;
  const xs = new Int32Array(w + 1);
  for (let x = 0; x <= w; x++) xs[x] = Math.min(W, Math.max(0, Math.round(roi.x0 + x / s)));
  for (let y = 0; y < h; y++) {
    const ya = Math.min(Hh - 1, Math.max(0, Math.round(roi.y0 + y / s))), yb = Math.max(ya + 1, Math.min(Hh, Math.round(roi.y0 + (y + 1) / s)));
    for (let x = 0; x < w; x++) {
      const xa = Math.min(W - 1, xs[x]), xb = Math.max(xa + 1, xs[x + 1]);
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = ya; yy < yb; yy++) for (let xx = xa; xx < xb; xx++) { const i = (yy * W + xx) * 4; r += src[i]; g += src[i + 1]; b += src[i + 2]; n++; }
      const o = (y * w + x) * 4;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255;
    }
  }
  return { data: out, width: w, height: h };
}

/** Gradient magnitude (|dx|+|dy|) of a gray image, optionally halved in size. */
function gradient(g, w, h) {
  const out = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    out[i] = Math.min(255, Math.abs(g[i + 1] - g[i - 1]) + Math.abs(g[i + w] - g[i - w]));
  }
  return out;
}

/**
 * Translation (dx, dy in pixels of these images) that best aligns b to a
 * (sum of absolute differences of the gradient images, ±maxShift, sub-pixel
 * by parabola fit). Used for holder wobble (setup check) and drift (play).
 */
export function estimateShift(a, b, w, h, maxShift = 6) {
  const ga = gradient(a, w, h), gb = gradient(b, w, h);
  const m = maxShift + 2, step = 2;
  const cost = (dx, dy) => {
    let s = 0, n = 0;
    for (let y = m; y < h - m; y += step) for (let x = m; x < w - m; x += step) {
      s += Math.abs(ga[y * w + x] - gb[(y + dy) * w + x + dx]); n++;
    }
    return s / Math.max(1, n);
  };
  let best = { dx: 0, dy: 0, c: Infinity };
  const C = {};
  for (let dy = -maxShift; dy <= maxShift; dy++) for (let dx = -maxShift; dx <= maxShift; dx++) {
    const c = cost(dx, dy); C[dx + "," + dy] = c;
    if (c < best.c) best = { dx, dy, c };
  }
  const sub = (cm, c0, cp) => { const d = cm - 2 * c0 + cp; return d > 1e-9 ? 0.5 * (cm - cp) / d : 0; };
  const bx = best.dx, by = best.dy;
  let dx = bx, dy = by;
  if (Math.abs(bx) < maxShift) dx += sub(C[(bx - 1) + "," + by], best.c, C[(bx + 1) + "," + by]);
  if (Math.abs(by) < maxShift) dy += sub(C[bx + "," + (by - 1)], best.c, C[bx + "," + (by + 1)]);
  return { dx, dy, mag: Math.hypot(dx, dy), cost: best.c };
}

// ── Setup check ───────────────────────────────────────────────────────────────
const level3 = (v, redFn, yellowFn) => (redFn(v) ? "red" : yellowFn(v) ? "yellow" : "green");

/** Board sample points (board coords) per sector: inner single area, away from wires. */
function sectorSamples(i, n = 24) {
  const pts = [];
  for (let k = 0; k < n; k++) {
    const r = R.bull25 + 18 + ((k * 7) % 12) / 12 * (R.triIn - R.bull25 - 30);
    const a = boundary(i) + (0.2 + 0.6 * ((k * 5) % 24) / 24) * 18 * Math.PI / 180;
    pts.push({ x: CX + r * Math.cos(a), y: CY + r * Math.sin(a) });
  }
  return pts;
}

/**
 * Light/exposure/sharpness metrics of one frame inside the calibrated board.
 * Black segments = even sector index, cream = odd (as js/board.js draws them).
 */
export function frameMetrics(img, calib) {
  const toImg = calib.toImg, gray = [], cream = [], black = [];
  for (let i = 0; i < 20; i++) {
    const vals = sectorSamples(i).map((p) => { const q = applyH(toImg, p.x, p.y); return sampleGray(img, q.x, q.y); }).filter((v) => v >= 0);
    if (!vals.length) continue;
    const m = vals.reduce((a, v) => a + v, 0) / vals.length;
    (i % 2 ? cream : black).push(m);
  }
  // all board pixels on a polar grid (also rings/numbers) for mean / over / under exposure
  for (let r = 6; r <= R.dblOut; r += 6) for (let a = 0; a < 360; a += Math.max(1.5, 180 / r)) {
    const q = applyH(toImg, CX + r * Math.cos(a * Math.PI / 180), CY + r * Math.sin(a * Math.PI / 180));
    const v = sampleGray(img, q.x, q.y); if (v >= 0) gray.push(v);
  }
  const mean = gray.reduce((a, v) => a + v, 0) / Math.max(1, gray.length);
  const over = gray.filter((v) => v >= 250).length / Math.max(1, gray.length);
  const under = gray.filter((v) => v <= 10).length / Math.max(1, gray.length);
  const avg = (a) => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length);
  const contrast = avg(cream) - avg(black);
  const even = cream.length ? Math.min(...cream) / Math.max(1, Math.max(...cream)) : 0;
  return { mean, over, under, contrast, even, sharp: sharpness(img, calib, contrast) };
}

/**
 * Edge sharpness inside the board: 99th percentile of the gradient
 * (central differences) on a gray copy scaled so the board is ~600 px,
 * divided by the cream/black contrast. A crisp wire/segment edge gives
 * ≈ 0.5, a defocused one (blur σ ≈ 3 px) ≈ 0.13. Unlike the variance of the
 * Laplacian this hardly reacts to sensor noise or to the light level.
 */
export function sharpness(img, calib, contrast = 100) {
  const bb = bbox(ringInImage(calib.toImg, R.dblOut, 48));
  const s = Math.min(1, 600 / Math.max(1, bb.x1 - bb.x0, bb.y1 - bb.y0));
  const roi = { x0: Math.max(0, bb.x0), y0: Math.max(0, bb.y0), x1: Math.min(img.width, bb.x1), y1: Math.min(img.height, bb.y1) };
  if (roi.x1 - roi.x0 < 8 || roi.y1 - roi.y0 < 8) return 0;
  const c = cropScale(img, roi, s), g = toGray(c), w = c.width, h = c.height;
  const ex = w / 2, ey = h / 2, hist = new Uint32Array(256);
  let n = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const nx = (x - ex) / ex, ny = (y - ey) / ey;
    if (nx * nx + ny * ny > 0.85) continue;
    const i = y * w + x;
    const gm = Math.min(255, Math.round(Math.hypot(g[i + 1] - g[i - 1], g[i + w] - g[i - w]) / 2));
    hist[gm]++; n++;
  }
  if (!n) return 0;
  let acc = 0, p99 = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= 0.99 * n) { p99 = v; break; } }
  return p99 / Math.max(20, contrast);
}

/**
 * How well the projected outer edge of the double ring lies on the edge in
 * the picture: at 60 angles, the radial offset (−10…+10 mm) with the
 * strongest brightness change. Returns the 90th percentile of |offset| in mm
 * (≈ 0 for a good calibration). Catches tap errors the bull check cannot
 * see (a point moved along its diagonal does not move the bull).
 */
export function gridFit(img, calib) {
  const u = CAM_CONFIG.unitsPerMm, offs = [];
  for (let k = 0; k < 60; k++) {
    const a = (k * 6 + 3) * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
    const prof = [];
    for (let o = -12; o <= 12; o += 0.5) {
      const r = R.dblOut + o * u, q = applyH(calib.toImg, CX + r * ca, CY + r * sa);
      prof.push(sampleGray(img, q.x, q.y));
    }
    if (prof.some((v) => v < 0)) continue;
    let best = 0, bo = 0;
    for (let i = 2; i < prof.length - 2; i++) {
      const d = Math.abs(prof[i + 2] + prof[i + 1] - prof[i - 1] - prof[i - 2]);
      const o = -12 + i * 0.5;
      if (Math.abs(o) <= 10 && d > best) { best = d; bo = o; }
    }
    if (best > 40) offs.push(Math.abs(bo));
  }
  if (offs.length < 20) return null;
  offs.sort((a, b) => a - b);
  return offs[Math.floor(offs.length * 0.9)];
}

/**
 * Traffic light per criterion. Inputs:
 *   calib       result of calibrate()
 *   frames      ≥ 2 RGBA frames spread over the check (full resolution)
 *   perf        { procMs, fps } measured on the device (optional)
 * Returns { items:[{id, level, value, hint}], worst, canPlay }.
 * `hint` is an i18n key (cam_hint_<id>_<problem>), `value` a short text.
 */
export function setupCheck(calib, frames, perf = {}) {
  const S = CAM_CONFIG.setup, items = [];
  const W = calib.frameW, H = calib.frameH;
  const add = (id, level, value, hint = null) => items.push({ id, level, value, hint: level === "green" ? null : hint });

  // 1. whole board in frame with margin
  const pts = ringInImage(calib.toImg, R.dblOut + 2, 72).concat(calib.points.slice(0, 4));
  const margin = Math.min(...pts.map((p) => Math.min(p.x / W, p.y / H, (W - p.x) / W, (H - p.y) / H)));
  add("frame", margin < 0 ? "red" : margin < S.marginYellow ? "yellow" : "green", `${Math.round(margin * 100)} %`, margin < 0 ? "cam_hint_frame_out" : "cam_hint_frame_tight");

  // 2. board size + delivered resolution
  const { major, minor } = ringDiameter(calib.toImg);
  add("size", level3(major, (v) => v < S.sizeRedPx, (v) => v < S.sizeYellowPx), `${Math.round(major)} px`, "cam_hint_size");
  const short = Math.min(W, H);
  add("resolution", short < CAM_CONFIG.minShortSide ? "yellow" : "green", `${W}×${H}`, "cam_hint_resolution");

  // 3. viewing angle, lens, calibration accuracy
  const el = calib.pose.elevation;
  const angLevel = el < S.angleYellow[0] ? "red" : el < S.angleGreen[0] || el > S.angleGreen[1] ? "yellow" : "green";
  add("angle", angLevel, `${Math.round(el)}°`, el > S.angleGreen[1] ? "cam_hint_angle_front" : "cam_hint_angle_flat");
  if (calib.pose.fEstimated) add("lens", calib.pose.hfovDeg > S.fovYellowDeg ? "yellow" : "green", `${Math.round(calib.pose.hfovDeg)}°`, "cam_hint_lens");
  const fit = gridFit(frames[frames.length - 1], calib);
  const calErr = Math.max(calib.bullErrMm ?? 0, fit ?? 0);
  if (calib.bullErrMm != null || fit != null) add("calib", level3(calErr, (v) => v > S.calibRedMm, (v) => v > S.calibYellowMm), `${calErr.toFixed(1)} mm`, "cam_hint_calib");

  // 4./5. sharpness + exposure (median frame = the last one)
  const m = frameMetrics(frames[frames.length - 1], calib);
  add("sharp", level3(m.sharp, (v) => v < S.sharpRed, (v) => v < S.sharpYellow), m.sharp.toFixed(2), "cam_hint_sharp");
  const bl = level3(m.mean, (v) => v < S.brightRed[0] || v > S.brightRed[1], (v) => v < S.brightYellow[0] || v > S.brightYellow[1]);
  add("bright", bl, m.mean.toFixed(0), m.mean < 128 ? "cam_hint_bright_dark" : "cam_hint_bright_bright");
  add("contrast", level3(m.contrast, (v) => v < S.contrastRed, (v) => v < S.contrastYellow), m.contrast.toFixed(0), "cam_hint_contrast");
  add("glare", level3(m.over, (v) => v > S.overRed, (v) => v > S.overYellow), `${(m.over * 100).toFixed(1)} %`, "cam_hint_glare");
  add("dark", level3(m.under, (v) => v > S.underRed, (v) => v > S.underYellow), `${(m.under * 100).toFixed(1)} %`, "cam_hint_dark");
  add("even", level3(m.even, (v) => v < S.evenRed, (v) => v < S.evenYellow), m.even.toFixed(2), "cam_hint_even");

  // 6. stability: shift of every frame against the first
  if (frames.length >= 2) {
    const bb = bbox(ringInImage(calib.toImg, R.dblOut, 48));
    const s = Math.min(1, 300 / Math.max(1, bb.x1 - bb.x0));
    const roi = { x0: Math.max(0, bb.x0), y0: Math.max(0, bb.y0), x1: Math.min(W, bb.x1), y1: Math.min(H, bb.y1) };
    const ref = cropScale(frames[0], roi, s), g0 = toGray(ref);
    let maxPx = 0;
    for (const f of frames.slice(1)) maxPx = Math.max(maxPx, estimateShift(g0, toGray(cropScale(f, roi, s)), ref.width, ref.height, 6).mag / s);
    const mm = maxPx / (major / (2 * 170));
    add("stable", level3(mm, (v) => v > S.stableRedMm, (v) => v > S.stableYellowMm), `${mm.toFixed(1)} mm`, "cam_hint_stable");
  }

  // 7. processing speed / frame rate
  if (perf.procMs != null || perf.fps != null) {
    const slow = (perf.procMs ?? 0) > S.procMsYellow || (perf.fps != null && perf.fps < S.fpsYellow);
    add("speed", slow ? "yellow" : "green", `${perf.procMs != null ? Math.round(perf.procMs) + " ms" : ""}${perf.fps != null ? " · " + Math.round(perf.fps) + " fps" : ""}`.replace(/^ · /, ""), "cam_hint_speed");
  }
  const worst = items.some((i) => i.level === "red") ? "red" : items.some((i) => i.level === "yellow") ? "yellow" : "green";
  return { items, worst, canPlay: worst !== "red", metrics: m, diameter: { major, minor } };
}

// ── Dart detector ─────────────────────────────────────────────────────────────
/** Distance (board units) from a board point to the nearest wire (ring or sector line). */
export function distToBorder(x, y) {
  const dx = x - CX, dy = y - CY, r = Math.hypot(dx, dy);
  let d = Math.min(...[R.bull, R.bull25, R.triIn, R.triOut, R.dblIn, R.dblOut].map((rr) => Math.abs(r - rr)));
  if (r > R.bull25 && r < R.dblOut + 4) {
    let a = Math.atan2(dy, dx) * 180 / Math.PI + 99; a = ((a % 18) + 18) % 18;
    d = Math.min(d, Math.min(a, 18 - a) * Math.PI / 180 * r);
  }
  return d;
}

const ringOf = (label) => (label === "Bull" ? "bull" : label === "Bull 25" ? "25" : label === "Miss" ? "miss" : label[0] === "T" ? "T" : label[0] === "D" ? "D" : "S");
const numberOf = (label) => (label === "Bull" || label === "Bull 25" ? 25 : label === "Miss" ? 0 : parseInt(label.replace(/^[TD]/, ""), 10));
/** Comparison of a suggestion with the confirmed label (accuracy view). */
export function compareLabels(sugg, fin) {
  if (!sugg || !fin) return null;
  return { exact: sugg === fin, number: numberOf(sugg) === numberOf(fin), ring: ringOf(sugg) === ringOf(fin) };
}

/**
 * Stateful detector for one calibration. Feed every frame (full-resolution
 * RGBA) to processFrame(img, now); it returns events:
 *   {type:"dart", svgX, svgY, label, score, miss, conf, tipImg, area}
 *   {type:"takeout"}            board back close to the empty reference
 *   {type:"paused", reason}     "moved" | "light" (suggestions stop until
 *                               recalibration / setEmptyCrop)
 *   {type:"rebase"}             a large change stayed (person, light) → new before-image
 * Call setEmptyReference(img) / setEmptyCrop(crop) with an empty board
 * (calibration end, manual reset). On the phone the crops come straight from
 * the video (drawImage of the ROI at procSize), so the full frame is never read.
 */
export class DartDetector {
  constructor(calib, cfg = CAM_CONFIG.detect) {
    this.cfg = cfg; this.calib = calib;
    const ring = ringInImage(calib.toImg, R.dblOut, 72), bb = bbox(ring);
    const size = Math.max(bb.x1 - bb.x0, bb.y1 - bb.y0);
    this.scale = Math.min(1, cfg.procBoardPx / size);
    const m = cfg.roiMargin * size;
    this.roi = { x0: Math.max(0, Math.floor(bb.x0 - m)), y0: Math.max(0, Math.floor(bb.y0 - m)), x1: Math.min(calib.frameW, Math.ceil(bb.x1 + m)), y1: Math.min(calib.frameH, Math.ceil(bb.y1 + m)) };
    const pxPerMm = (size * this.scale) / 340;
    this.mm2 = pxPerMm * pxPerMm; this.pxPerMm = pxPerMm;
    this.prev = null; this.last = null; this.empty = null; this.calRef = null;
    this.stable = 0; this.dirty = false; this.darts = 0;
    this.paused = null; this.globalSince = null; this.lastMonitor = 0; this.procMs = 0;
  }
  /** proc-image point → board coordinates */
  procToBoard(x, y) { return applyH(this.calib.toBoard, this.roi.x0 + x / this.scale, this.roi.y0 + y / this.scale); }
  /** The detector's crop of a full frame. */
  crop(img) { return cropScale(img, this.roi, this.scale); }

  /** Size of the detector's crops (draw the ROI of the video at this size and pass it to processCrop). */
  get procSize() { return { w: Math.max(1, Math.round((this.roi.x1 - this.roi.x0) * this.scale)), h: Math.max(1, Math.round((this.roi.y1 - this.roi.y0) * this.scale)) }; }

  setEmptyReference(img, now = 0) { this.setEmptyCrop(this.crop(img), now); }
  /** Empty board (calibration end, "board is empty" button): new reference, visit reset, pause lifted. */
  setEmptyCrop(c, now = 0) {
    this.empty = c; this.last = c; this.prev = c; this.darts = 0; this.stable = 0; this.dirty = false;
    if (!this.calRef) this.calRef = { gray: toGray(c), mean: meanOf(c) };
    else this.calRef.mean = meanOf(c); // light accepted as it is now (drift reference stays the calibration)
    this.paused = null; this.globalSince = null; this.lastMonitor = now;
  }
  /** Current frame becomes the "before" image (a dart was entered by hand that the camera missed). */
  acceptCrop(c) { this.last = c; this.darts++; }

  /**
   * Changed-pixel mask between two crops (max RGB channel difference). With
   * gradTol, the threshold grows with the local contrast of `a` (edges move
   * by sub-pixel amounts when the holder or board vibrates; a dart changes
   * flat areas too).
   */
  diff(a, b, thr, gradTol = 0) {
    const n = a.width * a.height, w = a.width, mask = new Uint8Array(n), mag = new Uint8Array(n);
    let ga = null;
    if (gradTol) {
      const g = toGray(a); ga = new Uint8Array(n);
      for (let j = w + 1; j < n - w - 1; j++) ga[j] = Math.max(Math.abs(g[j + 1] - g[j - 1]), Math.abs(g[j + w] - g[j - w]));
    }
    let count = 0;
    for (let i = 0, j = 0; j < n; i += 4, j++) {
      const d = Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2]));
      if (d > thr + (ga ? gradTol * ga[j] : 0)) { mask[j] = 1; mag[j] = d; count++; }
    }
    return { mask, mag, count };
  }

  processFrame(img, now = Date.now()) { return this.processCrop(this.crop(img), now); }

  processCrop(cur, now = Date.now()) {
    const t0 = (typeof performance !== "undefined" ? performance.now() : Date.now());
    const ev = [];
    this.cur = cur;
    if (!this.empty) this.setEmptyCrop(cur, now);
    // motion = change against the previous frame (subsampled)
    const a = this.prev.data, b = cur.data;
    let moving = 0, tot = 0;
    for (let i = 0; i < a.length; i += 16) { tot++; if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > this.cfg.motionThreshold) moving++; }
    this.prev = cur;
    if (moving / tot > this.cfg.motionFrac) { this.stable = 0; this.dirty = true; }
    else this.stable++;

    if (this.stable >= this.cfg.stableFrames && now - this.lastMonitor >= this.cfg.monitorEveryMs) {
      this.lastMonitor = now;
      const m = this.monitor(cur);
      if (m && !this.paused) { this.paused = m; ev.push({ type: "paused", reason: m }); }
    }
    if (this.stable === this.cfg.stableFrames && this.dirty) {
      this.dirty = false;
      const e = this.evaluate(cur, now);
      if (e) ev.push(e);
    } else if (this.globalSince && this.stable > this.cfg.stableFrames && now - this.globalSince > this.cfg.rebaseMs) {
      // Large change that stays (someone standing in front, light switched):
      // accept the scene as the new "before" image instead of going blind.
      this.last = cur; this.globalSince = null;
      ev.push({ type: "rebase" });
    }
    this.procMs = 0.8 * this.procMs + 0.2 * ((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0);
    return ev;
  }

  /** Camera moved against the calibration, or the light changed strongly? */
  monitor(cur) {
    if (!this.calRef) return null;
    const lum = meanOf(cur) / Math.max(1, this.calRef.mean);
    if (Math.abs(lum - 1) > this.cfg.lightChange) return "light";
    const sh = estimateShift(this.calRef.gray, toGray(cur), cur.width, cur.height, 8);
    this.lastDriftMm = sh.mag / this.pxPerMm;
    return this.lastDriftMm > this.cfg.driftRedMm ? "moved" : null;
  }

  /**
   * `ref` moved onto `cur` by the small global shift between them (holder or
   * board vibrating from the impact): without it every wire edge would show
   * up in the difference.
   */
  aligned(ref, cur) {
    const sh = estimateShift(toGray(cur), toGray(ref), cur.width, cur.height, 2);
    return sh.mag < 0.25 ? ref : shiftImage(ref, sh.dx, sh.dy);
  }

  evaluate(cur, now) {
    const c = this.cfg;
    const vsLast = this.diff(this.aligned(this.last, cur), cur, c.diffThreshold, c.edgeTolerance);
    if (this.darts > 0) {
      const vsEmpty = this.diff(this.aligned(this.empty, cur), cur, c.diffThreshold, c.edgeTolerance);
      if (vsEmpty.count < c.takeoutMm2 * this.mm2) {
        this.last = cur; this.darts = 0; this.globalSince = null;
        return { type: "takeout" };
      }
    }
    if (vsLast.count < c.minDartMm2 * this.mm2) { this.globalSince = null; return null; }
    if (vsLast.count > c.globalMm2 * this.mm2) { this.globalSince ??= now; return null; }
    this.globalSince = null;
    if (this.paused) return null;
    const blob = largestBlob(vsLast.mask, vsLast.mag, cur.width, cur.height, Math.max(4, c.gapMm * this.pxPerMm));
    if (!blob || blob.area < c.minDartMm2 * this.mm2) return null;
    if (blob.area > c.maxDartMm2 * this.mm2) return null;
    const dart = this.locate(blob, cur.width);
    this.last = cur; this.darts++;
    return { type: "dart", ...dart };
  }

  /** Tip of a dart blob: end of the main axis that lies toward the normals' vanishing point / the narrow end. */
  locate(blob, w) {
    const { pts, cx, cy } = blob;
    let sxx = 0, syy = 0, sxy = 0;
    for (let k = 0; k < pts.length; k++) { const x = pts[k] % w - cx, y = (pts[k] / w | 0) - cy; sxx += x * x; syy += y * y; sxy += x * y; }
    sxx /= pts.length; syy /= pts.length; sxy /= pts.length;
    const tr = sxx + syy, det = sxx * syy - sxy * sxy, disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
    const l1 = tr / 2 + disc, l2 = Math.max(1e-6, tr / 2 - disc);
    let ux = sxy, uy = l1 - sxx;
    if (Math.abs(ux) + Math.abs(uy) < 1e-9) { ux = sxx >= syy ? 1 : 0; uy = sxx >= syy ? 0 : 1; }
    const un = Math.hypot(ux, uy); ux /= un; uy /= un;
    const elong = Math.sqrt(l1 / l2);
    // Every dart is roughly a board normal, and all normals run to one image
    // point (vanishing point V, from the calibration): the tip is the blob end
    // toward V. Short / blobby blobs (camera nearly in line with the dart)
    // take the direction to V as their axis; long ones keep their own axis
    // unless it disagrees with V by more than 30°.
    let axisFrom = "pca", towardLo = null;
    const V = this.calib.pose?.vanish;
    let vx = 0, vy = 0, vDist = 0;
    if (V) { vx = (V.x - this.roi.x0) * this.scale - cx; vy = (V.y - this.roi.y0) * this.scale - cy; vDist = Math.hypot(vx, vy); }
    const extent = 2 * Math.sqrt(l1) * 1.7;
    if (V && vDist > 1.2 * extent) {
      const cosA = Math.abs(ux * vx + uy * vy) / vDist;
      if (elong < 2.5 || cosA < Math.cos(30 * Math.PI / 180)) { ux = vx / vDist; uy = vy / vDist; axisFrom = "vanish"; }
      if (ux * vx + uy * vy < 0) { ux = -ux; uy = -uy; }
      towardLo = false; // u points toward V → tip at the high end
    }
    const proj = new Float32Array(pts.length), lat = new Float32Array(pts.length);
    for (let k = 0; k < pts.length; k++) { const x = pts[k] % w - cx, y = (pts[k] / w | 0) - cy; proj[k] = x * ux + y * uy; lat[k] = -x * uy + y * ux; }
    const sorted = Float32Array.from(proj).sort();
    const pLo = sorted[Math.floor(sorted.length * 0.005)], pHi = sorted[Math.ceil(sorted.length * 0.995) - 1];
    const len = pHi - pLo;
    // width near each end (spread of the lateral coordinate in the outer 20 %)
    const endWidth = (lo) => {
      const v = [];
      for (let k = 0; k < pts.length; k++) if (lo ? proj[k] < pLo + 0.2 * len : proj[k] > pHi - 0.2 * len) v.push(lat[k]);
      if (v.length < 2) return 0;
      v.sort((a, b) => a - b);
      return v[Math.floor(v.length * 0.95)] - v[Math.floor(v.length * 0.05)];
    };
    const wLo = endWidth(true), wHi = endWidth(false);
    const narrowLo = wLo <= wHi;
    const tipLo = towardLo ?? narrowLo;
    const tEnd = tipLo ? pLo : pHi;
    // lateral position at the tip: median of the pixels in the last 6 % of the length
    const near = [];
    for (let k = 0; k < pts.length; k++) if (tipLo ? proj[k] < pLo + 0.06 * len : proj[k] > pHi - 0.06 * len) near.push(lat[k]);
    near.sort((a, b) => a - b);
    const l = near.length ? near[near.length >> 1] : 0;
    const tx = cx + ux * tEnd - uy * l, ty = cy + uy * tEnd + ux * l;
    const b = this.procToBoard(tx, ty);
    const hit = hitFromXY(b.x, b.y) || { score: 0, label: "Miss", miss: true };
    // confidence
    let conf = 1;
    if (elong < this.cfg.minElongation && axisFrom === "pca") conf *= 0.6;
    if (towardLo != null && towardLo !== narrowLo) conf *= 0.7;
    const bd = distToBorder(b.x, b.y) / CAM_CONFIG.unitsPerMm;
    if (bd < this.cfg.borderLowMm) conf *= 0.5; else if (bd < 2 * this.cfg.borderLowMm) conf *= 0.8;
    return {
      svgX: Math.round(b.x * 10) / 10, svgY: Math.round(b.y * 10) / 10, label: hit.label, score: hit.score, miss: !!hit.miss,
      conf: Math.round(conf * 100) / 100, area: blob.area, axis: axisFrom, elong: Math.round(elong * 10) / 10, borderMm: Math.round(bd * 10) / 10,
      tipImg: { x: Math.round(this.roi.x0 + tx / this.scale), y: Math.round(this.roi.y0 + ty / this.scale) },
    };
  }
}

/** RGBA image moved by (dx, dy) pixels, bilinear (content at p comes from p + (dx, dy)). */
function shiftImage(img, dx, dy) {
  const { width: w, height: h, data } = img, out = new Uint8ClampedArray(data.length);
  const ix = Math.floor(dx), iy = Math.floor(dy), fx = dx - ix, fy = dy - iy;
  for (let y = 0; y < h; y++) {
    const y0 = Math.min(h - 1, Math.max(0, y + iy)), y1 = Math.min(h - 1, Math.max(0, y + iy + 1));
    for (let x = 0; x < w; x++) {
      const x0 = Math.min(w - 1, Math.max(0, x + ix)), x1 = Math.min(w - 1, Math.max(0, x + ix + 1));
      const a = (y0 * w + x0) * 4, b = (y0 * w + x1) * 4, c = (y1 * w + x0) * 4, d = (y1 * w + x1) * 4, o = (y * w + x) * 4;
      for (let k = 0; k < 3; k++) out[o + k] = (data[a + k] * (1 - fx) + data[b + k] * fx) * (1 - fy) + (data[c + k] * (1 - fx) + data[d + k] * fx) * fy;
      out[o + 3] = 255;
    }
  }
  return { data: out, width: w, height: h };
}

function meanOf(c) { let s = 0; for (let i = 0; i < c.data.length; i += 16) s += c.data[i] + c.data[i + 1] + c.data[i + 2]; return s / (c.data.length / 16) / 3; }

/**
 * The dart blob: 8-connected components of the mask (after a 1-px dilation
 * that closes gaps where the dart crosses a wire of similar colour), then the
 * largest component plus every component within `gap` pixels of it (bbox
 * distance, repeated) — a black shaft on a black segment leaves no
 * difference, so point/barrel and flight are often separate pieces.
 */
function largestBlob(mask, mag, w, h, gap = 10) {
  const dil = new Uint8Array(mask.length);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (mask[i] || mask[i - 1] || mask[i + 1] || mask[i - w] || mask[i + w]) dil[i] = 1;
  }
  const lab = new Int32Array(mask.length), stack = new Int32Array(mask.length);
  const comps = [];
  let id = 0;
  for (let s = 0; s < mask.length; s++) {
    if (!dil[s] || lab[s]) continue;
    id++; let sp = 0; stack[sp++] = s; lab[s] = id;
    const pts = [];
    let x0 = w, y0 = h, x1 = 0, y1 = 0;
    while (sp) {
      const i = stack[--sp];
      const x = i % w, y = (i / w) | 0;
      if (mask[i]) { pts.push(i); if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = ny * w + nx;
        if (dil[j] && !lab[j]) { lab[j] = id; stack[sp++] = j; }
      }
    }
    if (pts.length >= 4) comps.push({ pts, x0, y0, x1, y1 });
  }
  if (!comps.length) return null;
  comps.sort((a, b) => b.pts.length - a.pts.length);
  const group = [comps[0]], rest = comps.slice(1);
  const box = { ...comps[0] };
  let grew = true;
  while (grew) {
    grew = false;
    for (let k = rest.length - 1; k >= 0; k--) {
      const c = rest[k];
      const dx = Math.max(0, c.x0 - box.x1, box.x0 - c.x1), dy = Math.max(0, c.y0 - box.y1, box.y0 - c.y1);
      if (Math.hypot(dx, dy) > gap) continue;
      // only pieces near the line of the main piece's bbox growth — avoid swallowing far noise
      group.push(c); rest.splice(k, 1); grew = true;
      box.x0 = Math.min(box.x0, c.x0); box.y0 = Math.min(box.y0, c.y0); box.x1 = Math.max(box.x1, c.x1); box.y1 = Math.max(box.y1, c.y1);
    }
  }
  const pts = group.flatMap((c) => c.pts);
  let sx = 0, sy = 0;
  for (const i of pts) { sx += i % w; sy += (i / w) | 0; }
  return { pts, area: pts.length, cx: sx / pts.length, cy: sy / pts.length, pieces: group.length };
}
