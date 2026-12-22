/**
 * camSynth.js — synthetic camera frames for the camera autoscoring tests
 * (browser module, used by tests/camera-*.test.mjs). No real photos.
 *
 * World: board plane z = 0 in board units (js/board.js SVG system, origin
 * moved to the bull), x right, y down, z into the wall (thrower at z < 0).
 * Camera: pinhole, square pixels, principal point in the centre, looking at
 * the bull from elevation `el` (90° = in front) and azimuth `az` (0° = right
 * of the board, 90° = below, -90° = above, 180° = left).
 */
import { slicePath, CX, CY, R, SECTORS, sectorAngle, toRad, polarXY } from "../../js/board.js";

const UNITS_PER_MM = R.dblOut / 170;

/** Top-down board texture, `size` px for 480 board units (−30…450). */
export function boardTexture(size = 960) {
  const c = new OffscreenCanvas(size, size), g = c.getContext("2d");
  const s = size / 480;
  g.fillStyle = "#b9ad97"; g.fillRect(0, 0, size, size); // wall
  g.setTransform(s, 0, 0, s, 30 * s, 30 * s);
  g.fillStyle = "#151412"; g.beginPath(); g.arc(CX, CY, 226, 0, 2 * Math.PI); g.fill(); // board edge (black surround)
  const cream = "#E8DCBE", black = "#1d1b16", red = "#C8362B", green = "#1E9B55";
  for (let i = 0; i < 20; i++) {
    const even = i % 2 === 0;
    for (const [a, b, col] of [[R.bull25, R.triIn, even ? black : cream], [R.triIn, R.triOut, even ? red : green], [R.triOut, R.dblIn, even ? black : cream], [R.dblIn, R.dblOut, even ? red : green]]) {
      g.fillStyle = col; g.fill(new Path2D(slicePath(a, b, i)));
    }
  }
  g.fillStyle = green; g.beginPath(); g.arc(CX, CY, R.bull25, 0, 7); g.fill();
  g.fillStyle = red; g.beginPath(); g.arc(CX, CY, R.bull, 0, 7); g.fill();
  // wires
  g.strokeStyle = "#c9c9c9"; g.lineWidth = 1.1;
  for (const r of [R.bull, R.bull25, R.triIn, R.triOut, R.dblIn, R.dblOut]) { g.beginPath(); g.arc(CX, CY, r, 0, 7); g.stroke(); }
  for (let i = 0; i < 20; i++) { const a = sectorAngle(i); const [x1, y1] = polarXY(R.bull25, a), [x2, y2] = polarXY(R.dblOut, a); g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); }
  g.fillStyle = "#eeeeee"; g.font = "bold 18px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
  for (let i = 0; i < 20; i++) { const [x, y] = polarXY(R.numR + 4, sectorAngle(i) + toRad(9)); g.fillText(String(SECTORS[i]), x, y); }
  // a little sisal-like texture so sharpness / noise behave like a real surface
  g.setTransform(1, 0, 0, 1, 0, 0);
  const img = g.getImageData(0, 0, size, size);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < img.data.length; i += 4) { const n = (rnd() - 0.5) * 18; img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n; }
  return { data: img.data, width: size, height: size, s, off: 30 };
}

const norm = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Camera; distMm from the bull; hfov in degrees; aim = board point (units) the camera looks at. */
export function makeCamera({ w = 1280, h = 720, el = 65, az = 0, distMm = 650, hfov = 67, roll = 0, aim = { x: CX, y: CY }, shift = { x: 0, y: 0 } } = {}) {
  const d = distMm * UNITS_PER_MM, e = toRad(el), a = toRad(az);
  const target = [aim.x - CX, aim.y - CY, 0];
  const C = [d * Math.cos(e) * Math.cos(a), d * Math.cos(e) * Math.sin(a), -d * Math.sin(e)];
  const z = norm([target[0] - C[0], target[1] - C[1], target[2] - C[2]]);
  let down = [0, 1, 0];
  if (Math.abs(dot(down, z)) > 0.95) down = [1, 0, 0];
  let y = norm(down.map((v, i) => v - dot(down, z) * z[i]));
  let x = cross(y, z);
  if (roll) { const r = toRad(roll), c = Math.cos(r), s = Math.sin(r); const nx = x.map((v, i) => c * v + s * y[i]), ny = y.map((v, i) => -s * x[i] + c * v); x = nx; y = ny; }
  const f = (w / 2) / Math.tan(toRad(hfov / 2));
  const cam = { w, h, f, C, Rm: [x, y, z], shift };
  cam.project = (P) => { // world (units, origin bull) → image px
    const q = [P[0] - C[0], P[1] - C[1], P[2] - C[2]];
    const pc = [dot(x, q), dot(y, q), dot(z, q)];
    return { x: f * pc[0] / pc[2] + w / 2 + shift.x, y: f * pc[1] / pc[2] + h / 2 + shift.y, z: pc[2] };
  };
  cam.boardToImage = (bx, by) => cam.project([bx - CX, by - CY, 0]);
  // image px → board (units, SVG system) by intersecting the ray with z = 0
  cam.imageToBoard = (u, v) => {
    const xc = (u - w / 2 - shift.x) / f, yc = (v - h / 2 - shift.y) / f;
    const dir = [x[0] * xc + y[0] * yc + z[0], x[1] * xc + y[1] * yc + z[1], x[2] * xc + y[2] * yc + z[2]];
    const t = -C[2] / dir[2];
    if (t <= 0) return { x: 1e6, y: 1e6 }; // above the horizon of the wall plane (flat view)
    return { x: C[0] + t * dir[0] + CX, y: C[1] + t * dir[1] + CY };
  };
  return cam;
}

/** Clean (noise-free) camera image of the empty board; ss = supersampling per axis (flat views compress the texture several times). */
export function renderBoard(cam, tex, ss = 1) {
  if (ss > 1) {
    const big = renderBoard({ w: cam.w * ss, h: cam.h * ss, imageToBoard: (u, v) => cam.imageToBoard(u / ss, v / ss) }, tex);
    const out = new Uint8ClampedArray(cam.w * cam.h * 4);
    for (let y = 0; y < cam.h; y++) for (let x = 0; x < cam.w; x++) for (let c = 0; c < 4; c++) {
      let s = 0;
      for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) s += big.data[((y * ss + j) * cam.w * ss + x * ss + i) * 4 + c];
      out[(y * cam.w + x) * 4 + c] = s / (ss * ss);
    }
    return { data: out, width: cam.w, height: cam.h };
  }
  const { w, h } = cam, out = new Uint8ClampedArray(w * h * 4), T = tex.data, S = tex.width;
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
    const b = cam.imageToBoard(u + 0.5, v + 0.5);
    const tx = (b.x + tex.off) * tex.s, ty = (b.y + tex.off) * tex.s;
    const o = (v * w + u) * 4;
    if (tx < 0 || ty < 0 || tx >= S - 1 || ty >= S - 1) { out[o] = 120; out[o + 1] = 112; out[o + 2] = 100; out[o + 3] = 255; continue; }
    const x0 = tx | 0, y0 = ty | 0, fx = tx - x0, fy = ty - y0;
    const i00 = (y0 * S + x0) * 4, i10 = i00 + 4, i01 = i00 + S * 4, i11 = i01 + 4;
    for (let c = 0; c < 3; c++) out[o + c] = (T[i00 + c] * (1 - fx) + T[i10 + c] * fx) * (1 - fy) + (T[i01 + c] * (1 - fx) + T[i11 + c] * fx) * fy;
    out[o + 3] = 255;
  }
  return { data: out, width: w, height: h };
}

/**
 * Draws a steel-tip dart into the image (in place). tip = board point
 * (units, SVG system); dir = direction out of the board (default straight
 * toward the thrower, slightly flight-up), colours per part.
 */
export function drawDart(img, cam, tip, { dir = [0, -0.18, -1], flight = [40, 90, 210], shadow = false, pointMm = 4 } = {}) {
  const c = new OffscreenCanvas(img.width, img.height), g = c.getContext("2d");
  g.putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
  const d = norm(dir), P0 = [tip.x - CX, tip.y - CY, 0];
  const at = (mm) => { const s = mm * UNITS_PER_MM; return cam.project([P0[0] + d[0] * s, P0[1] + d[1] * s, P0[2] + d[2] * s]); };
  const seg = (a, b, widthMm, color) => {
    const p = at(a), q = at(b);
    const wpx = Math.max(1, cam.f * widthMm * UNITS_PER_MM / ((p.z + q.z) / 2));
    g.strokeStyle = color; g.lineWidth = wpx; g.lineCap = "butt";
    g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(q.x, q.y); g.stroke();
  };
  if (shadow) { // soft shadow to the lower right, on the board plane
    g.globalAlpha = 0.35; g.strokeStyle = "#000"; g.lineWidth = 6;
    const s0 = cam.boardToImage(tip.x, tip.y), s1 = cam.boardToImage(tip.x + 40, tip.y + 60);
    g.beginPath(); g.moveTo(s0.x, s0.y); g.lineTo(s1.x, s1.y); g.stroke(); g.globalAlpha = 1;
  }
  // Visible part of the point only: the rest is inside the sisal. (Until 012 it was drawn from −3 mm, i.e.
  // visible through the board — 1 mm off at 65°, but 8 mm off on the board at 20°.)
  const pt = pointMm - 4;
  seg(0, 4 + pt, 2.2, "#d8d8d8");        // point
  seg(4 + pt, 52 + pt, 7, "#6d6f73");    // tungsten barrel
  seg(52 + pt, 88 + pt, 5, "#202020");   // shaft
  // flight: a cross seen from the side ≈ a wide quad
  const f0 = at(86 + pt), f1 = at(122 + pt);
  const wpx = cam.f * 30 * UNITS_PER_MM / ((f0.z + f1.z) / 2);
  g.strokeStyle = `rgb(${flight.join(",")})`; g.lineWidth = Math.max(2, wpx * 0.55);
  g.beginPath(); g.moveTo(f0.x, f0.y); g.lineTo(f1.x, f1.y); g.stroke();
  const out = g.getImageData(0, 0, img.width, img.height);
  return { data: out.data, width: img.width, height: img.height };
}

/** Several darts [{tip, opts}] on the empty board, far ones first (nearer darts cover them). */
export function drawDarts(clean, cam, darts) {
  const depth = (d) => cam.project([d.tip.x - CX, d.tip.y - CY, 0]).z;
  return [...darts].sort((a, b) => depth(b) - depth(a)).reduce((img, d) => drawDart(img, cam, d.tip, d.opts), clean);
}

/** Copy with lighting gain/offset, a horizontal light gradient and Gaussian-ish noise. */
export function light(img, { gain = 1, offset = 0, gradient = 0, noise = 4, seed = 1 } = {}) {
  const out = new Uint8ClampedArray(img.data.length), w = img.width;
  let s = seed * 9973 + 1;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0, p = 0; i < out.length; i += 4, p++) {
    const gx = 1 + gradient * ((p % w) / w - 0.5);
    const n = noise ? (rnd() + rnd() + rnd() - 1.5) * noise * 1.4 : 0;
    for (let c = 0; c < 3; c++) out[i + c] = img.data[i + c] * gain * gx + offset + n;
    out[i + 3] = 255;
  }
  return { data: out, width: img.width, height: img.height };
}

/** Box blur (radius r, `passes` times ≈ Gaussian), for "out of focus". */
export function blur(img, r = 3, passes = 2) {
  let src = img.data;
  const { width: w, height: h } = img;
  for (let p = 0; p < passes; p++) {
    const tmp = new Float32Array(src.length), out = new Uint8ClampedArray(src.length);
    for (let y = 0; y < h; y++) for (let c = 0; c < 3; c++) {
      let acc = 0; for (let x = -r; x <= r; x++) acc += src[(y * w + Math.min(w - 1, Math.max(0, x))) * 4 + c];
      for (let x = 0; x < w; x++) { tmp[(y * w + x) * 4 + c] = acc / (2 * r + 1); acc += src[(y * w + Math.min(w - 1, x + r + 1)) * 4 + c] - src[(y * w + Math.max(0, x - r)) * 4 + c]; }
    }
    for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
      let acc = 0; for (let y = -r; y <= r; y++) acc += tmp[(Math.min(h - 1, Math.max(0, y)) * w + x) * 4 + c];
      for (let y = 0; y < h; y++) { out[(y * w + x) * 4 + c] = acc / (2 * r + 1); acc += tmp[(Math.min(h - 1, y + r + 1) * w + x) * 4 + c] - tmp[(Math.max(0, y - r) * w + x) * 4 + c]; }
    }
    for (let i = 3; i < out.length; i += 4) out[i] = 255;
    src = out;
  }
  return { data: src, width: w, height: h };
}

/** Big blob in front of the board (a person / hand), for motion and "global change". */
export function occlude(img, { x = 0.5, y = 0.5, r = 0.25, color = [60, 50, 45] } = {}) {
  const out = new Uint8ClampedArray(img.data), { width: w, height: h } = img;
  const cx = x * w, cy = y * h, rr = r * Math.min(w, h);
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
    if ((u - cx) ** 2 + ((v - cy) * 0.6) ** 2 > rr * rr) continue;
    const o = (v * w + u) * 4; out[o] = color[0]; out[o + 1] = color[1]; out[o + 2] = color[2];
  }
  return { data: out, width: w, height: h };
}

/** Image positions of the calibration points (CAL_POINTS order) with ±jitter px. */
export function calibrationTaps(cam, calPoints, jitter = 0, seed = 3) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * jitter;
  return calPoints.map((p) => { const q = cam.boardToImage(p.x, p.y); return { x: q.x + rnd(), y: q.y + rnd() }; });
}

/** Board point (SVG units) for a field: ring "S"|"T"|"D"|"SO"(outer single)|"25"|"Bull", number, fraction across the sector (0..1, 0.5 = middle), radial fraction inside the ring. */
export function fieldPoint(num, ring, across = 0.5, radial = 0.5) {
  if (ring === "Bull") return { x: CX + 2, y: CY - 1 };
  if (ring === "25") return { x: CX + (R.bull + R.bull25) / 2, y: CY };
  const i = SECTORS.indexOf(num);
  const [r0, r1] = { S: [R.bull25, R.triIn], T: [R.triIn, R.triOut], SO: [R.triOut, R.dblIn], D: [R.dblIn, R.dblOut] }[ring];
  const r = r0 + (r1 - r0) * radial, a = sectorAngle(i) + toRad(18 * across);
  return { x: CX + r * Math.cos(a), y: CY + r * Math.sin(a) };
}
