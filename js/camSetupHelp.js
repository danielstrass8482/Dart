/**
 * camSetupHelp.js — drawings of the recommended phone positions (camera.html,
 * step 1). Plain SVG, no photos. A: beside the board (seen from above),
 * B: above the board (seen from the side), C: further away with tele/zoom.
 */
const WALL = "#6b6f76", GOLD = "#D4AF37", CYAN = "#4fd1c5", RED = "#e74c3c";
const text = (x, y, s, { fill = "#ddd", size = 9, anchor = "middle" } = {}) => `<text x="${x}" y="${y}" fill="${fill}" font-size="${size}" font-weight="700" text-anchor="${anchor}">${s}</text>`;
const phone = (x, y, deg) => `<g transform="translate(${x} ${y}) rotate(${deg})"><rect x="-3" y="-11" width="6" height="22" rx="2" fill="#111" stroke="${GOLD}" stroke-width="1.6"/><circle cx="-3.4" cy="-6" r="1.8" fill="${CYAN}"/></g>`;
const cone = (p, a, b) => `<polygon points="${p} ${a} ${b}" fill="${CYAN}" opacity=".22"/>`;
const dim = (x1, y1, x2, y2) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#ddd" stroke-width="1" marker-start="url(#cam-arr)" marker-end="url(#cam-arr)"/>`;
const svg = (label, body) => `<svg viewBox="0 0 220 140" role="img" aria-label="${label}"><defs><marker id="cam-arr" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0 0 6 3 0 6z" fill="#ddd"/></marker></defs>${body}</svg>`;
const flight = (points, x, y, t) => `<polygon points="${points}" fill="${RED}" opacity=".22"/>${text(x, y, t("cam_pos_flug"), { fill: "#ff8f82" })}`;

/** Three figures as HTML; t = translation function. */
export function setupHelpHTML(t) {
  const wallTop = `<rect x="0" y="6" width="220" height="8" fill="${WALL}"/>`;
  const a = svg(t("cam_pos_a_titel"), wallTop
    + `<rect x="42" y="14" width="76" height="7" fill="${GOLD}"/>` + flight("48,21 112,21 104,140 56,140", 80, 112, t)
    + `<line x1="172" y1="14" x2="172" y2="56" stroke="#999" stroke-width="2.5"/>` + cone("168,57", "42,21", "118,21") + phone(172, 60, 24)
    + dim(120, 80, 166, 80) + text(143, 91, "25–40 cm") + dim(192, 15, 192, 58) + text(206, 34, "20–30") + text(206, 44, "cm") + text(180, 112, t("cam_pos_frei"), { fill: CYAN }));
  const b = svg(t("cam_pos_b_titel"), `<rect x="6" y="0" width="8" height="140" fill="${WALL}"/>`
    + `<rect x="14" y="58" width="7" height="72" fill="${GOLD}"/>` + flight("21,64 21,124 220,108 220,76", 150, 97, t)
    + `<line x1="14" y1="22" x2="64" y2="22" stroke="#999" stroke-width="2.5"/>` + cone("66,24", "21,58", "21,130") + phone(68, 20, 48)
    + dim(15, 10, 66, 10) + text(100, 13, "30–45 cm") + dim(92, 26, 92, 58) + text(118, 45, "25–40 cm") + text(178, 30, t("cam_pos_frei"), { fill: CYAN }));
  const c = svg(t("cam_pos_c_titel"), wallTop
    + `<rect x="30" y="14" width="46" height="7" fill="${GOLD}"/>` + flight("34,21 72,21 68,140 38,140", 53, 112, t)
    + cone("182,96", "30,21", "76,21") + phone(186, 99, 42) + dim(90, 30, 172, 100) + text(160, 58, "1,5–2,5 m") + text(168, 128, t("cam_pos_frei"), { fill: CYAN }));
  return [["a", a], ["b", b], ["c", c]].map(([k, s]) => `<figure class="cam-pos" data-pos="${k}">${s}<figcaption><b>${t(`cam_pos_${k}_titel`)}</b> ${t(`cam_pos_${k}_text`)}</figcaption></figure>`).join("");
}
