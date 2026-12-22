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
  /** Requested camera resolutions, best first (getUserMedia ideal, next one if the browser refuses); min. acceptable shorter side. */
  request: [{ width: 3840, height: 2160 }, { width: 1920, height: 1080 }, { width: 1280, height: 720 }],
  minShortSide: 720,
  setup: {
    marginYellow: 0.05,          // ring + calibration points ≥ 5 % inside every frame edge
    shortRedPx: 120,             // SHORT axis of the projected outer double ring in delivered pixels
    shortYellowPx: 220,          //   (8 mm double ring ≈ 2.8 px at 120, 5.2 px at 220 across the short axis)
    angleGreen: [25, 80],        // camera elevation over the board face (90° = straight in front); outside → yellow
    angleRed: 15,                // below: practically edge-on
    fovYellowDeg: 90,            // estimated field of view of the long frame side above this → probably ultra-wide lens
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
    frameMaxSide: 1920,          // the check's full frames are read at most this large (4K frames: too much memory)
    procMsYellow: 120,           // detector time per frame on this phone
    fpsYellow: 12,               // delivered camera frame rate
  },
  detect: {
    procBoardPx: 420,            // the board's largest extent in the processing image …
    procShortPx: 300,            // … but at least this for its short axis (flat view), if the camera delivers it
    procMaxPixels: 900000,       // upper limit of the processing image (speed)
    roiHeightMm: 170,            // region of interest = board edge + everything up to this far in front of it (darts)
    roiMargin: 0.06,             //   + this × board size per side
    motionThreshold: 28,         // per-pixel change (max RGB channel) that counts as motion
    motionFrac: 0.0015,          // more changed pixels than this share of the ROI = "moving"
    stableFrames: 3,             // frames in a row without motion before a change is evaluated
    diffThreshold: 30,           // before/after difference that belongs to the dart mask
    softDiff: 9,                 // mean difference along the dart axis that still counts as its (silver) point …
    pointMm: 45,                 //   … at most this far beyond the clear part of the blob
    edgeTolerance: 0.5,          // + this × local contrast of the before-image (sub-pixel vibration on wires/edges)
    // areas: mm² at the depth of the board point behind the pixel (scale from the homography, see mm2Map())
    minDartMm2: 120,             // dart blob area — smaller = noise
    minPieceMm2: 50,             // its largest connected piece (barrel or flight) — many tiny pieces = wobble
    maxDartMm2: 9000,            // larger single blob = not a dart (hand, shadow)
    globalMm2: 14000,            // changed area above this = person/light, never a dart
    takeoutMm2: 160,             // board this close to the empty reference = darts pulled out
    gapMm: 26,                   // pieces of one dart closer than this are merged (shaft without contrast)
    axisGapMm: 75,               // … up to this far when they lie on the dart's axis (barrel + shaft without contrast)
    axisSideMm: 5,               //   max. distance from that axis
    minElongation: 2.2,          // blob major/minor axis below this → low confidence
    axisMaxDeg: 30,              // dart axis may differ this much from the board normal in the picture
    knownFrac: 0.7,              // piece lying this much on earlier darts = they moved, not a new dart
    removedFrac: 0.75,           // changed pixels that look like the empty board again = dart pulled / fallen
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

/** Similarity that moves points to mean 0, mean distance √2 (conditioning). */
function normalizer(pts) {
  const n = pts.length, mx = pts.reduce((a, p) => a + p.x, 0) / n, my = pts.reduce((a, p) => a + p.y, 0) / n;
  const k = Math.SQRT2 / (pts.reduce((a, p) => a + Math.hypot(p.x - mx, p.y - my), 0) / n || 1);
  return { k, mx, my, fwd: [k, 0, -k * mx, 0, k, -k * my, 0, 0, 1], inv: [1 / k, 0, mx, 0, 1 / k, my, 0, 0, 1] };
}
/** Scaled so that h33 = 1 (left alone where h33 ≈ 0: frame corner on the horizon of a flat board). */
const normH = (H) => { const m = Math.max(...H.map(Math.abs)); return Math.abs(H[8]) > 1e-9 * m ? H.map((v) => v / H[8]) : H; };

/**
 * Homography (row-major 9 numbers) mapping src[i] → dst[i]; ≥ 4 points (least
 * squares). Solved in normalized coordinates around the points' centre: with
 * a flat camera the board's horizon may run through the picture, so fixing
 * h33 = 1 at the frame corner would be ill-conditioned.
 */
export function solveHomography(src, dst) {
  const ns = normalizer(src), nd = normalizer(dst);
  const A = [], b = [];
  for (let i = 0; i < src.length; i++) {
    const x = (src[i].x - ns.mx) * ns.k, y = (src[i].y - ns.my) * ns.k, u = (dst[i].x - nd.mx) * nd.k, v = (dst[i].y - nd.my) * nd.k;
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
  return h ? normH(mul3(nd.inv, mul3([...h, 1], ns.fwd))) : null;
}

export function applyH(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return { x: (H[0] * x + H[1] * y + H[2]) / w, y: (H[3] * x + H[4] * y + H[5]) / w };
}

export function invertH(H) {
  const [a, b, c, d, e, f, g, h, i] = H;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-18 * Math.max(...H.map(Math.abs)) ** 3) return null;
  const inv = [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map((v) => v / det);
  return normH(inv);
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
 * principal point in the frame centre. The focal length follows from the two
 * conditions on the rotation columns (orthogonal, equal length), solved
 * together as one least-squares problem in 1/f²: rotation-invariant, and
 * stable for a tele lens (hardly any perspective → 1/f² ≈ 0). Nearly frontal
 * (columns equal without any f) it cannot be determined: a typical phone main
 * lens (≈ 67° along the long side) is assumed.
 * elevation: angle between the board face and the line board centre → camera
 * (90° = straight in front). n: board normal into the wall, camera
 * coordinates; r1, r2, t: board axes and bull position (board units).
 */
export function estimatePose(toImg, w, h) {
  const cx = w / 2, cy = h / 2, long = Math.max(w, h);
  // board origin at the bull, principal point at the origin; sign: bull in front of the camera
  let Hc = mul3([1, 0, -cx, 0, 1, -cy, 0, 0, 1], mul3(toImg, [1, 0, CX, 0, 1, CY, 0, 0, 1]));
  Hc = Hc.map((v) => v / Hc[8]);
  const [h11, h12, h13, h21, h22, h23, h31, h32, h33] = Hc;
  const a1 = 2 * (h11 * h12 + h21 * h22), a2 = h11 * h11 + h21 * h21 - h12 * h12 - h22 * h22;
  const b1 = 2 * h31 * h32, b2 = h31 * h31 - h32 * h32, aa = Math.hypot(a1, a2), size2 = h11 * h11 + h21 * h21 + h12 * h12 + h22 * h22;
  let f = (long / 2) / Math.tan(33.5 * Math.PI / 180), fEstimated = false;
  if (aa > 0.15 * size2) { // ≈ below 58–60° elevation for any lens …
    const g = -(a1 * b1 + a2 * b2) / (aa * aa);
    f = 1 / Math.sqrt(Math.min(1 / (0.3 * long) ** 2, Math.max(1 / (8 * long) ** 2, g)));
    fEstimated = true;
  } else if (Math.hypot(h31, h32) * R.dblOut > 0.03) { // … steeper: needs noticeable perspective
    const g = -(a1 * b1 + a2 * b2) / (aa * aa || 1);
    if (g > 1 / (5 * long) ** 2 && g < 1 / (0.2 * long) ** 2) { f = 1 / Math.sqrt(g); fEstimated = true; }
  }
  const c1 = [h11 / f, h21 / f, h31], c2 = [h12 / f, h22 / f, h32];
  const n1 = Math.hypot(...c1), n2 = Math.hypot(...c2), lam = 2 / (n1 + n2);
  // closest orthonormal pair (tap errors make the columns slightly non-orthogonal)
  const u1 = c1.map((v) => v / n1), u2 = c2.map((v) => v / n2);
  const p = u1.map((v, i) => v + u2[i]), q = u1.map((v, i) => v - u2[i]), pn = Math.hypot(...p) * Math.SQRT2, qn = Math.hypot(...q) * Math.SQRT2;
  const r1 = p.map((v, i) => v / pn + q[i] / qn), r2 = p.map((v, i) => v / pn - q[i] / qn);
  const t = [h13 / f * lam, h23 / f * lam, h33 * lam], tn = Math.hypot(...t);
  let n = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
  const nt = n[0] * t[0] + n[1] * t[1] + n[2] * t[2];
  if (nt < 0) n = n.map((v) => -v);
  const elevation = Math.asin(Math.min(1, Math.abs(nt) / tn)) * 180 / Math.PI;
  const fov = (side) => 2 * Math.atan(side / 2 / f) * 180 / Math.PI;
  return { f, fEstimated, hfovDeg: fov(w), fovLongDeg: fov(long), elevation, n, r1, r2, t, cx, cy };
}

/**
 * Direction (unit vector) in which a board normal runs into the board at
 * image point (x, y). Same as "toward the vanishing point of the normals",
 * but also right when that point is at infinity or behind the camera (flat view).
 */
export function normalDirAt(pose, x, y) {
  const dx = pose.f * pose.n[0] - pose.n[2] * (x - pose.cx), dy = pose.f * pose.n[1] - pose.n[2] * (y - pose.cy), d = Math.hypot(dx, dy);
  return { x: dx / (d || 1), y: dy / (d || 1), strength: d / pose.f }; // strength ≈ 0: looking straight along the normal
}

/** How much larger (length) something `mm` in front of a board point looks than on the board itself; 1…1.8 (phone right beside the board). */
function liftScale(pose, bx, by, mm) {
  const zb = pose.r1[2] * (bx - CX) + pose.r2[2] * (by - CY) + pose.t[2], z = zb - pose.n[2] * mm * CAM_CONFIG.unitsPerMm;
  return z <= zb / 1.8 ? 1.8 : Math.max(1, zb / z);
}

/** Image point of a board point lifted `mm` off the board toward the thrower; null behind / very close to the camera. */
export function liftedPoint(pose, bx, by, mm) {
  const X = bx - CX, Y = by - CY, k = mm * CAM_CONFIG.unitsPerMm;
  const P = [0, 1, 2].map((i) => pose.r1[i] * X + pose.r2[i] * Y + pose.t[i] - pose.n[i] * k);
  return P[2] < 0.1 * pose.t[2] ? null : { x: pose.f * P[0] / P[2] + pose.cx, y: pose.f * P[1] / P[2] + pose.cy };
}

// ── Board outline in the image ────────────────────────────────────────────────
export function ringInImage(toImg, r = R.dblOut, n = 72) {
  const pts = [];
  for (let i = 0; i < n; i++) { const a = i / n * 2 * Math.PI; pts.push(applyH(toImg, CX + r * Math.cos(a), CY + r * Math.sin(a))); }
  return pts;
}
export const BOARD_EDGE = 226 * CAM_CONFIG.unitsPerMm; // radius of the whole board (≈ 451 mm across) in board units
export function bbox(pts) {
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}
/** Longest / shortest extent of the projected outer double ring (pixels). */
export function ringDiameter(toImg) {
  const pts = ringInImage(toImg, R.dblOut, 72);
  let major = 0, minor = Infinity;
  for (let k = 0; k < 60; k++) {
    const c = Math.cos(k * Math.PI / 60), s = Math.sin(k * Math.PI / 60), v = pts.map((p) => p.x * c + p.y * s);
    const d = Math.max(...v) - Math.min(...v);
    major = Math.max(major, d); minor = Math.min(minor, d);
  }
  return { major, minor };
}
/** Length on the board (mm, at the bull) of an image shift (dx, dy) — large along the short axis of a flat view. */
export function shiftMm(calib, dx, dy) {
  const b = applyH(calib.toImg, CX, CY), q = applyH(calib.toBoard, b.x + dx, b.y + dy);
  return Math.hypot(q.x - CX, q.y - CY) / CAM_CONFIG.unitsPerMm;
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
  if (maxShift > 3 && w > 160 && h > 160) { // coarse at half size, then ±2 around it
    const c = estimateShift(half(a, w, h), half(b, w, h), w >> 1, h >> 1, Math.ceil(maxShift / 2));
    return shiftSearch(a, b, w, h, 2, Math.round(2 * c.dx), Math.round(2 * c.dy));
  }
  return shiftSearch(a, b, w, h, maxShift, 0, 0);
}
/** Gray image at half size (2×2 mean). */
function half(g, w, h) {
  const W = w >> 1, H = h >> 1, out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = 2 * y * w + 2 * x; out[y * W + x] = (g[i] + g[i + 1] + g[i + w] + g[i + w + 1] + 2) >> 2; }
  return out;
}
/** Best shift within ±maxShift around (ox, oy). */
function shiftSearch(a, b, w, h, maxShift, ox, oy) {
  const ga = gradient(a, w, h), gb = gradient(b, w, h);
  const m = maxShift + 2 + Math.max(Math.abs(ox), Math.abs(oy)), step = 2;
  const cost = (dx, dy) => {
    let s = 0, n = 0;
    for (let y = m; y < h - m; y += step) for (let x = m; x < w - m; x += step) {
      s += Math.abs(ga[y * w + x] - gb[(y + dy) * w + x + dx]); n++;
    }
    return s / Math.max(1, n);
  };
  let best = { dx: ox, dy: oy, c: Infinity };
  const C = {};
  for (let dy = oy - maxShift; dy <= oy + maxShift; dy++) for (let dx = ox - maxShift; dx <= ox + maxShift; dx++) {
    const c = cost(dx, dy); C[dx + "," + dy] = c;
    if (c < best.c) best = { dx, dy, c };
  }
  const sub = (cm, c0, cp) => { const d = cm - 2 * c0 + cp; return d > 1e-9 ? 0.5 * (cm - cp) / d : 0; };
  const bx = best.dx, by = best.dy;
  let dx = bx, dy = by;
  if (Math.abs(bx - ox) < maxShift) dx += sub(C[(bx - 1) + "," + by], best.c, C[(bx + 1) + "," + by]);
  if (Math.abs(by - oy) < maxShift) dy += sub(C[bx + "," + (by - 1)], best.c, C[bx + "," + (by + 1)]);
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
 *   frames      ≥ 2 RGBA frames spread over the check (whole frame; may be
 *               smaller than calib.frameW × frameH, e.g. of a 4K camera)
 *   perf        { procMs, fps } measured on the device (optional)
 * Returns { items:[{id, level, value, hint}], worst, canPlay }.
 * `hint` is an i18n key (cam_hint_<id>_<problem>), `value` a short text.
 */
export function setupCheck(calib, frames, perf = {}) {
  const S = CAM_CONFIG.setup, items = [];
  const W = calib.frameW, H = calib.frameH;
  const k = frames[0].width / W; // scale of the frames
  const calF = k === 1 ? calib : calibrate(calib.points.map((p) => ({ x: p.x * k, y: p.y * k })), frames[0].width, frames[0].height);
  const add = (id, level, value, hint = null) => items.push({ id, level, value, hint: level === "green" ? null : hint });

  // 1. whole board in frame with margin
  const pts = ringInImage(calib.toImg, R.dblOut + 2, 72).concat(calib.points.slice(0, 4));
  const margin = Math.min(...pts.map((p) => Math.min(p.x / W, p.y / H, (W - p.x) / W, (H - p.y) / H)));
  add("frame", margin < 0 ? "red" : margin < S.marginYellow ? "yellow" : "green", `${Math.round(margin * 100)} %`, margin < 0 ? "cam_hint_frame_out" : "cam_hint_frame_tight");

  // 2. board size + delivered resolution
  const { major, minor } = ringDiameter(calib.toImg);
  add("size", level3(minor, (v) => v < S.shortRedPx, (v) => v < S.shortYellowPx), `${Math.round(major)}×${Math.round(minor)} px`, "cam_hint_size");
  const short = Math.min(W, H);
  add("resolution", short < CAM_CONFIG.minShortSide ? "yellow" : "green", `${W}×${H}`, "cam_hint_resolution");

  // 3. viewing angle, lens, calibration accuracy
  const el = calib.pose.elevation;
  const el1 = Math.round(el), angLevel = level3(el1, (v) => v < S.angleRed, (v) => v < S.angleGreen[0] || v > S.angleGreen[1]);
  add("angle", angLevel, `${el1}°`, el1 < S.angleRed ? "cam_hint_angle_edge" : el1 < S.angleGreen[0] ? "cam_hint_angle_flat" : "cam_hint_angle_front");
  if (calib.pose.fEstimated) add("lens", calib.pose.fovLongDeg > S.fovYellowDeg ? "yellow" : "green", `${Math.round(calib.pose.fovLongDeg)}°`, "cam_hint_lens");
  const fit = gridFit(frames[frames.length - 1], calF);
  const calErr = Math.max(calib.bullErrMm ?? 0, fit ?? 0);
  if (calib.bullErrMm != null || fit != null) add("calib", level3(calErr, (v) => v > S.calibRedMm, (v) => v > S.calibYellowMm), `${calErr.toFixed(1)} mm`, "cam_hint_calib");

  // 4./5. sharpness + exposure (median frame = the last one)
  const m = frameMetrics(frames[frames.length - 1], calF);
  add("sharp", level3(m.sharp, (v) => v < S.sharpRed, (v) => v < S.sharpYellow), m.sharp.toFixed(2), "cam_hint_sharp");
  const bl = level3(m.mean, (v) => v < S.brightRed[0] || v > S.brightRed[1], (v) => v < S.brightYellow[0] || v > S.brightYellow[1]);
  add("bright", bl, m.mean.toFixed(0), m.mean < 128 ? "cam_hint_bright_dark" : "cam_hint_bright_bright");
  add("contrast", level3(m.contrast, (v) => v < S.contrastRed, (v) => v < S.contrastYellow), m.contrast.toFixed(0), "cam_hint_contrast");
  add("glare", level3(m.over, (v) => v > S.overRed, (v) => v > S.overYellow), `${(m.over * 100).toFixed(1)} %`, "cam_hint_glare");
  add("dark", level3(m.under, (v) => v > S.underRed, (v) => v > S.underYellow), `${(m.under * 100).toFixed(1)} %`, "cam_hint_dark");
  add("even", level3(m.even, (v) => v < S.evenRed, (v) => v < S.evenYellow), m.even.toFixed(2), "cam_hint_even");

  // 6. stability: shift of every frame against the first
  if (frames.length >= 2) {
    const bb = bbox(ringInImage(calF.toImg, R.dblOut, 48));
    const s = Math.min(1, Math.max(300 / major, 200 / minor) / k); // flat view: enough pixels across the short axis
    const roi = { x0: Math.max(0, bb.x0), y0: Math.max(0, bb.y0), x1: Math.min(frames[0].width, bb.x1), y1: Math.min(frames[0].height, bb.y1) };
    const ref = cropScale(frames[0], roi, s), g0 = toGray(ref);
    let mm = 0;
    for (const f of frames.slice(1)) {
      const sh = estimateShift(g0, toGray(cropScale(f, roi, s)), ref.width, ref.height, 6);
      mm = Math.max(mm, shiftMm(calF, sh.dx / s, sh.dy / s));
    }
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
    // region of interest: board edge + the space in front of it that darts occupy
    // (they stick out toward the camera side, far beyond the board in a flat view)
    const edge = ringInImage(calib.toImg, BOARD_EDGE, 72), size = ringDiameter(calib.toImg);
    const lifted = [0.4, 0.7, 1].flatMap((q) => edge.map((_, i) => { const a = i / 72 * 2 * Math.PI; return liftedPoint(calib.pose, CX + BOARD_EDGE * Math.cos(a), CY + BOARD_EDGE * Math.sin(a), q * cfg.roiHeightMm); })).filter(Boolean);
    const bb = bbox(edge.concat(lifted)), m = cfg.roiMargin * size.major;
    this.roi = { x0: Math.max(0, Math.floor(bb.x0 - m)), y0: Math.max(0, Math.floor(bb.y0 - m)), x1: Math.min(calib.frameW, Math.ceil(bb.x1 + m)), y1: Math.min(calib.frameH, Math.ceil(bb.y1 + m)) };
    this.scale = Math.min(1, Math.max(cfg.procBoardPx / size.major, cfg.procShortPx / size.minor),
      Math.sqrt(cfg.procMaxPixels / ((this.roi.x1 - this.roi.x0) * (this.roi.y1 - this.roi.y0))));
    this.initScale();
    this.prev = null; this.last = null; this.empty = null; this.calRef = null;
    this.stable = 0; this.dirty = false; this.darts = 0; this.known = null;
    this.dartMm = null; // length of the visit's darts as seen (point … flight end)
    this.paused = null; this.globalSince = null; this.lastMonitor = 0; this.procMs = 0;
  }
  /**
   * Pixels per mm depend on the depth: the last row of the image → board
   * homography is ∝ 1/depth, linear in the image position. Limited to the
   * range on the board (pixels beside it / above its horizon have no depth).
   */
  initScale() {
    const { toBoard: H, toImg } = this.calib, w = (p) => H[6] * p.x + H[7] * p.y + H[8];
    const bull = applyH(toImg, CX, CY), w0 = w(bull), e = 0.5;
    // true px/mm at the bull = the larger singular value of the board → image Jacobian there
    const jx = applyH(toImg, CX + e, CY), kx = applyH(toImg, CX - e, CY), jy = applyH(toImg, CX, CY + e), ky = applyH(toImg, CX, CY - e);
    const a = jx.x - kx.x, c = jx.y - kx.y, b = jy.x - ky.x, d = jy.y - ky.y, q = a * a + b * b + c * c + d * d, det = a * d - b * c;
    const s1 = Math.sqrt((q + Math.sqrt(Math.max(0, q * q - 4 * det * det))) / 2);
    this.pxPerMm = s1 * CAM_CONFIG.unitsPerMm * this.scale;
    const rel = ringInImage(toImg, R.dblOut, 72).map((p) => w(p) / w0);
    const lo = Math.min(...rel), hi = Math.max(...rel);
    this.pxPerMmAt = (x, y) => this.pxPerMm * Math.min(hi, Math.max(lo, w({ x: this.roi.x0 + x / this.scale, y: this.roi.y0 + y / this.scale }) / w0));
    this.mm2Map = null;
    // phone right beside the board: flights of the nearest darts look much larger than the board behind them
    this.nearScale = Math.max(...ringInImage([1, 0, 0, 0, 1, 0, 0, 0, 1], R.dblOut, 24).map((p) => liftScale(this.calib.pose, p.x, p.y, 100)));
  }
  /** Σ area (mm²) of the mask's pixels. */
  areaMm2(mask, width) {
    if (!this.mm2Map || this.mm2Map.length !== mask.length) {
      this.mm2Map = new Float32Array(mask.length);
      for (let j = 0; j < mask.length; j++) this.mm2Map[j] = 1 / this.pxPerMmAt(j % width, (j / width) | 0) ** 2;
    }
    let s = 0;
    for (let j = 0; j < mask.length; j++) if (mask[j]) s += this.mm2Map[j];
    return s;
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
    this.empty = c; this.last = c; this.prev = c; this.darts = 0; this.known = null; this.stable = 0; this.dirty = false;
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
    const n = a.width * a.height, w = a.width, mask = new Uint8Array(n), soft = new Uint8Array(n); // soft: difference above the edge tolerance, no threshold
    let ga = null;
    if (gradTol) {
      const g = toGray(a); ga = new Uint8Array(n);
      for (let j = w + 1; j < n - w - 1; j++) ga[j] = Math.max(Math.abs(g[j + 1] - g[j - 1]), Math.abs(g[j + w] - g[j - w]));
    }
    let count = 0;
    for (let i = 0, j = 0; j < n; i += 4, j++) {
      const d = Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2]));
      const e = d - (ga ? gradTol * ga[j] : 0);
      if (e > 0) soft[j] = e;
      if (e > thr) { mask[j] = 1; count++; }
    }
    if (ga) count = dropThinLines(mask, w);
    return { mask, soft, count };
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
    const sh = estimateShift(this.calRef.gray, toGray(cur), cur.width, cur.height, Math.max(8, Math.ceil(1.5 * this.cfg.driftRedMm * this.pxPerMm)));
    this.lastDriftMm = shiftMm(this.calib, sh.dx / this.scale, sh.dy / this.scale);
    return this.lastDriftMm > this.cfg.driftRedMm ? "moved" : null;
  }

  /**
   * `ref` moved onto `cur` by the small global shift between them (holder or
   * board vibrating from the impact): without it every wire edge would show
   * up in the difference.
   */
  aligned(ref, cur) {
    const sh = estimateShift(toGray(cur), toGray(ref), cur.width, cur.height, this.pxPerMm > 1.8 ? 4 : 2);
    return sh.mag < 0.25 ? ref : shiftImage(ref, sh.dx, sh.dy);
  }

  evaluate(cur, now) {
    const c = this.cfg, w = cur.width;
    const vsLast = this.diff(this.aligned(this.last, cur), cur, c.diffThreshold, c.edgeTolerance);
    let vsEmpty = null;
    if (this.darts > 0) {
      vsEmpty = this.diff(this.aligned(this.empty, cur), cur, c.diffThreshold, c.edgeTolerance);
      if (this.areaMm2(vsEmpty.mask, w) < c.takeoutMm2) {
        this.last = cur; this.darts = 0; this.known = null; this.globalSince = null;
        return { type: "takeout" };
      }
    }
    const changed = this.areaMm2(vsLast.mask, w);
    if (changed < c.minDartMm2) { this.globalSince = null; return null; }
    if (changed > c.globalMm2 * this.nearScale ** 2) { this.globalSince ??= now; return null; }
    this.globalSince = null;
    if (this.paused) return null;
    const blob = largestBlob(vsLast.mask, w, cur.height, {
      gapAt: (x, y) => Math.max(4, c.gapMm * this.pxPerMmAt(x, y)), known: this.known, knownFrac: c.knownFrac,
      onAxis: (pts, piece) => this.onAxis(pts, piece, w),
    });
    if (!blob) return null;
    const area = blob.pts.reduce((a, i) => a + this.mm2Map[i], 0);
    if (area < c.minDartMm2 || blob.mainPts.reduce((a, i) => a + this.mm2Map[i], 0) < c.minPieceMm2) return null;
    const at = this.procToBoard(principal(blob.pts, w).cx, principal(blob.pts, w).cy);
    if (area > c.maxDartMm2 * liftScale(this.calib.pose, at.x, at.y, 100) ** 2) { this.globalSince = now; return null; }
    // One dart pulled or fallen out while others stay: the change looks like the empty board again.
    if (vsEmpty && blob.pts.filter((i) => !vsEmpty.mask[i]).length > c.removedFrac * blob.pts.length) { this.last = cur; return null; }
    const dart = this.locate(blob, w, cur.height, area, vsLast.soft);
    this.last = cur; this.darts++;
    this.known ||= new Uint8Array(vsLast.mask.length);
    for (const i of blob.pts) for (const j of [i, i - 1, i + 1, i - w, i + w]) if (j >= 0 && j < this.known.length) this.known[j] = 1;
    return { type: "dart", ...dart };
  }

  /** Does `piece` continue the dart `pts` (gap ≤ axisGapMm along its axis, hardly any sideways)? */
  onAxis(pts, piece, w) {
    const c = this.cfg, A = principal(pts, w), B = principal(piece, w), px = this.pxPerMmAt(A.cx, A.cy);
    const nd = normalDirAt(this.calib.pose, this.roi.x0 + A.cx / this.scale, this.roi.y0 + A.cy / this.scale);
    if (nd.strength <= 0.1) return false;
    let { ux, uy } = A;
    if (A.elong < 2.5 || Math.abs(ux * nd.x + uy * nd.y) < Math.cos(c.axisMaxDeg * Math.PI / 180)) { ux = nd.x; uy = nd.y; }
    const span = (p) => { let lo = Infinity, hi = -Infinity; for (const i of p) { const s = (i % w) * ux + ((i / w) | 0) * uy; if (s < lo) lo = s; if (s > hi) hi = s; } return [lo, hi]; };
    const [a0, a1] = span(pts), [b0, b1] = span(piece), gap = Math.max(0, b0 - a1, a0 - b1);
    const dx = B.cx - A.cx, dy = B.cy - A.cy, side = Math.abs(-dx * uy + dy * ux), along = Math.abs(dx * ux + dy * uy);
    // a stubby piece (only the flight) gives its axis less exactly: allow some angle
    return gap <= c.axisGapMm * px && side <= c.axisSideMm * px + along * (A.elong < 2.5 ? 0.27 : 0.06);
  }

  /**
   * Tip of a dart blob. Every dart is roughly a board normal, whose direction
   * in the picture is known from the calibration (normalDirAt) — the tip is
   * the blob's end in that direction. The axis is the line within axisMaxDeg
   * of the normal that runs through the blob for the longest way (point,
   * barrel, shaft and flight lie on one line; shadows do not), refined by the
   * middles of the narrow cross-sections (the wide flight counts little).
   */
  locate(blob, w, h, area, soft) {
    const { pts, cx, cy } = blob;
    let { ux, uy, elong } = principal(pts, w);
    const nd = normalDirAt(this.calib.pose, this.roi.x0 + cx / this.scale, this.roi.y0 + cy / this.scale);
    const px = this.pxPerMmAt(cx, cy);
    if (ux * nd.x + uy * nd.y < 0) { ux = -ux; uy = -uy; } // u points into the board
    const cosMax = Math.cos(this.cfg.axisMaxDeg * Math.PI / 180) - 1e-6;
    let axisFrom = "pca", side0 = 0;
    if (nd.strength > 0.1) {
      const bin = Math.max(2, 4 * px), best = { n: 0 }, pcaDeg = Math.atan2(nd.x * uy - nd.y * ux, nd.x * ux + nd.y * uy) * 180 / Math.PI;
      for (let deg = -this.cfg.axisMaxDeg; deg <= this.cfg.axisMaxDeg; deg += 2) {
        const c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180), ax = nd.x * c - nd.y * s, ay = nd.x * s + nd.y * c;
        const seen = new Set(), n = new Map();
        for (const i of pts) {
          const x = i % w - cx, y = (i / w | 0) - cy, q = Math.round(x * ax + y * ay), l = Math.round((-x * ay + y * ax) / bin), key = (l + 500) * 10000 + q + 5000;
          if (!seen.has(key)) { seen.add(key); n.set(l, (n.get(l) || 0) + 1); }
        }
        // equal length: the line nearer to the blob's middle and main axis (tiny weights)
        for (const [l, k] of n) { const v = k - 0.3 * Math.abs(l) - 0.05 * Math.abs(deg - (elong > 2.5 ? pcaDeg : 0)); if (v > best.n) Object.assign(best, { n: v, ax, ay, l: l * bin }); }
      }
      axisFrom = "vanish";
      if (best.n) { ux = best.ax; uy = best.ay; side0 = best.l; }
    }
    let lo = 0, hi = 0, l0 = side0, slope = 0, ends = [0, 0], slices = [];
    for (let pass = 0; pass < 3; pass++) {
      // cross-sections, 1 px each, along u
      const S = new Map();
      for (const i of pts) { const x = i % w - cx, y = (i / w | 0) - cy, s = Math.round(x * ux + y * uy); let v = S.get(s); if (!v) S.set(s, v = []); v.push(-x * uy + y * ux); }
      slices = [...S].map(([s, v]) => { v.sort((a, b) => a - b); return { s, v, mid: v[v.length >> 1], width: v[v.length - 1] - v[0] + 1 }; }).sort((a, b) => a.s - b.s);
      lo = slices[0].s; hi = slices[slices.length - 1].s;
      const third = (hi - lo) / 5;
      ends = [slices.filter((c) => c.s <= lo + third), slices.filter((c) => c.s >= hi - third)].map((e) => e.map((c) => c.width).sort((a, b) => a - b)[e.length >> 1]);
      let fit = { m: 0, l: l0 };
      for (let it = 0; it < 4; it++) {
        let W = 0, ms = 0, ml = 0;
        const use = slices.filter((c) => Math.abs(c.mid - fit.l - fit.m * c.s) < Math.max(2, (it ? 2.5 : 5) * px));
        if (use.length < 5) break;
        for (const c of use) { const g = 1 / (c.width + 1) ** 2; W += g; ms += g * c.s; ml += g * c.mid; }
        ms /= W; ml /= W;
        let ss = 0, sl = 0;
        for (const c of use) { const g = 1 / (c.width + 1) ** 2; ss += g * (c.s - ms) ** 2; sl += g * (c.s - ms) * (c.mid - ml); }
        const mm = ss > 0 ? sl / ss : 0;
        fit = { m: mm, l: ml - mm * ms };
      }
      l0 = fit.l; slope = fit.m;
      if (pass === 2 || Math.abs(slope) < 0.01) break;
      // turn the axis onto the fitted line, unless that leaves the cone around the normal
      const k = 1 / Math.hypot(1, slope), vx = (ux - slope * uy) * k, vy = (uy + slope * ux) * k;
      if (nd.strength > 0.1 && vx * nd.x + vy * nd.y < cosMax) { slope = 0; break; }
      ux = vx; uy = vy; l0 *= k;
    }
    // Tip: last cross-section that still has pixels on the axis. A narrow one
    // (point) may lie a bit beside it: an earlier dart covering part of this
    // one shifts the visible middles; the axis then moves over to the point.
    const tol = Math.max(1.2, 1.6 * px), side = this.cfg.axisSideMm * px, line = (q) => l0 + slope * q;
    const on = slices.filter((c) => c.v.some((l) => Math.abs(l - line(c.s)) <= tol) || (c.width <= side && Math.abs(c.mid - line(c.s)) <= side));
    const end = on[on.length - 1];
    let sTip = end ? end.s : hi;
    if (end && !end.v.some((l) => Math.abs(l - line(end.s)) <= tol)) {
      const last = on.slice(-5).map((c) => c.mid).sort((a, b) => a - b);
      l0 += last[last.length >> 1] - line(end.s);
    }
    const at = (q) => { const l = l0 + slope * q; return { x: cx + ux * q - uy * l, y: cy + uy * q + ux * l }; };
    const known = (q) => { const p = at(q), x = Math.round(p.x), y = Math.round(p.y); return x >= 0 && y >= 0 && x < w && y < h && !!this.known?.[y * w + x]; };
    // A silver point on a cream field hardly differs: follow the axis further
    // as long as the difference on it stays above the one beside it.
    if (soft) {
      const val = (q, side) => { const p = at(q); let v = 0; for (const o of [-0.6, 0, 0.6]) { const x = Math.round(p.x - uy * (side + o)), y = Math.round(p.y + ux * (side + o)); v += x >= 0 && y >= 0 && x < w && y < h ? soft[y * w + x] / 3 : 0; } return v; };
      const off = Math.max(4, this.cfg.axisSideMm * px), step = [0, 1, 2, 3];
      const mean = (q, side) => step.reduce((a, k) => a + val(q + k, side), 0) / step.length;
      for (let q = sTip + 1, end = sTip + this.cfg.pointMm * px, miss = 0; q < end && miss < 3; q++) {
        if (mean(q, 0) > Math.max(this.cfg.softDiff, 1.6 * Math.max(mean(q, off), mean(q, -off)))) { sTip = q + step.length / 2; miss = 0; } else miss++;
      }
    }
    // Length (px) in the picture of a dart of `mm` whose tip is at proc point p.
    const lenAt = (p, mm) => { const b = this.procToBoard(p.x, p.y), e = liftedPoint(this.calib.pose, b.x, b.y, mm); return e ? Math.hypot((e.x - this.roi.x0) * this.scale - p.x, (e.y - this.roi.y0) * this.scale - p.y) : Infinity; };
    // Tip at an earlier dart: the visible end is not the tip, that dart covers
    // it. The flight end is visible → tip = one dart length (from the visit's
    // fully visible darts) further along the axis.
    const hidden = [1, 2, 3].some((k) => known(sTip + k));
    if (!hidden && !known(lo - 2) && nd.strength > 0.3) {
      let mm = 60; while (mm < 200 && lenAt(at(sTip), mm) < sTip - lo) mm += 2;
      if (mm > 80 && mm < 200) this.dartMm = mm;
    } else if (hidden && this.dartMm) {
      for (let q = sTip; q < sTip + this.dartMm * px; q++) if (q - lo >= lenAt(at(q), this.dartMm)) { sTip = q; break; }
    }
    const { x: tx, y: ty } = at(sTip);
    const b = this.procToBoard(tx + 0.5, ty + 0.5);
    const hit = hitFromXY(b.x, b.y) || { score: 0, label: "Miss", miss: true };
    // confidence
    let conf = 1;
    if (elong < this.cfg.minElongation && axisFrom === "pca") conf *= 0.6;
    if (ends[1] > ends[0]) conf *= 0.7; // the wide end (flight) should be away from the board
    if (hidden || (this.dartMm && sTip - lo < 0.8 * lenAt({ x: tx, y: ty }, this.dartMm))) conf *= 0.5; // only part of the dart visible
    const bd = distToBorder(b.x, b.y) / CAM_CONFIG.unitsPerMm;
    if (bd < this.cfg.borderLowMm) conf *= 0.5; else if (bd < 2 * this.cfg.borderLowMm) conf *= 0.8;
    return {
      svgX: Math.round(b.x * 10) / 10, svgY: Math.round(b.y * 10) / 10, label: hit.label, score: hit.score, miss: !!hit.miss,
      conf: Math.round(conf * 100) / 100, area: Math.round(area), axis: axisFrom, elong: Math.round(elong * 10) / 10, borderMm: Math.round(bd * 10) / 10,
      tipImg: { x: Math.round(this.roi.x0 + tx / this.scale), y: Math.round(this.roi.y0 + ty / this.scale) },
    };
  }
}

/**
 * Removes changed pixels without a changed area around them (fewer than 4 of
 * the 3×3 pixels): one-pixel lines along wires and ring edges are what is left
 * of a slightly moved camera, a dart is wider. Returns the remaining count.
 */
function dropThinLines(mask, w) {
  const src = mask.slice();
  let count = 0;
  for (let j = 0; j < src.length; j++) {
    if (!src[j]) continue;
    let n = 0;
    for (const r of [j - w, j, j + w]) n += (src[r - 1] || 0) + (src[r] || 0) + (src[r + 1] || 0);
    if (n < 4) mask[j] = 0; else count++;
  }
  return count;
}

/** Centre, main axis (unit vector) and elongation of a set of pixel indices. */
function principal(pts, w) {
  let cx = 0, cy = 0, sxx = 0, syy = 0, sxy = 0;
  for (const i of pts) { cx += i % w; cy += (i / w) | 0; }
  cx /= pts.length; cy /= pts.length;
  for (const i of pts) { const x = i % w - cx, y = ((i / w) | 0) - cy; sxx += x * x; syy += y * y; sxy += x * y; }
  sxx /= pts.length; syy /= pts.length; sxy /= pts.length;
  const tr = sxx + syy, disc = Math.sqrt(Math.max(0, tr * tr / 4 - (sxx * syy - sxy * sxy)));
  const l1 = tr / 2 + disc, l2 = Math.max(1e-6, tr / 2 - disc);
  let ux = sxy, uy = l1 - sxx;
  if (Math.abs(ux) + Math.abs(uy) < 1e-9) { ux = sxx >= syy ? 1 : 0; uy = sxx >= syy ? 0 : 1; }
  const un = Math.hypot(ux, uy);
  return { cx, cy, ux: ux / un, uy: uy / un, elong: Math.sqrt(l1 / l2) };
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
 * difference, so point/barrel and flight are often separate pieces. Pieces
 * lying on earlier darts (`known` mask) are those darts wobbling, unless they
 * continue the new dart's axis.
 */
function largestBlob(mask, w, h, { gapAt, known, knownFrac, onAxis }) {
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
    if (pts.length >= 4) comps.push({ pts, x0, y0, x1, y1, old: !!known && pts.reduce((a, i) => a + known[i], 0) > knownFrac * pts.length });
  }
  if (!comps.length) return null;
  comps.sort((a, b) => a.old - b.old || b.pts.length - a.pts.length);
  if (comps[0].old) return null;
  const group = [comps[0]], rest = comps.slice(1);
  const box = { ...comps[0] }, gap = gapAt((box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2);
  let grew = true;
  while (grew) {
    grew = false;
    for (let k = rest.length - 1; k >= 0; k--) {
      const c = rest[k];
      if (c.old) continue; // only taken over below, if it lies on the new dart's axis
      const dx = Math.max(0, c.x0 - box.x1, box.x0 - c.x1), dy = Math.max(0, c.y0 - box.y1, box.y0 - c.y1);
      if (Math.hypot(dx, dy) > gap) continue;
      // only pieces near the line of the main piece's bbox growth — avoid swallowing far noise
      group.push(c); rest.splice(k, 1); grew = true;
      box.x0 = Math.min(box.x0, c.x0); box.y0 = Math.min(box.y0, c.y0); box.x1 = Math.max(box.x1, c.x1); box.y1 = Math.max(box.y1, c.y1);
    }
  }
  // pieces further away on the dart's own axis (background as grey as the barrel, black shaft on black)
  let pts = group.flatMap((c) => c.pts);
  for (grew = true; grew;) {
    grew = false;
    for (let k = rest.length - 1; k >= 0; k--) if (onAxis(pts, rest[k].pts)) { pts = pts.concat(rest[k].pts); group.push(rest[k]); rest.splice(k, 1); grew = true; }
  }
  let sx = 0, sy = 0;
  for (const i of pts) { sx += i % w; sy += (i / w) | 0; }
  return { pts, mainPts: comps[0].pts, area: pts.length, cx: sx / pts.length, cy: sy / pts.length, pieces: group.length };
}
