/**
 * sessionRules.mjs — JS model of the dart_video_sessions rules (firestore.rules +
 * storage.rules) for the offline tests' in-memory backends. The real rules are
 * checked separately against the Firebase Rules test API (scripts/test-video-session-rules.js).
 *
 * guard(docs, op, path, data, uid, now) → error string or null; for "set" the
 * server-timestamp marker {__ts:true} must already be replaced by the caller
 * (use `resolveTs`).
 */
export const EXPIRY_MS = 12 * 3600 * 1000;
const ID_RE = /^[A-Z0-9]{16,40}$/;
export const resolveTs = (data, now = Date.now()) =>
  Object.fromEntries(Object.entries(data || {}).map(([k, v]) => [k, v && v.__ts ? now : v]));

export function guard(docs, op, path, data, uid, now = Date.now()) {
  const m = path.match(/^dart_video_sessions\/(.+)$/);
  if (!m) return null;
  if (!uid) return "permission-denied";
  const name = m[1], DENY = "permission-denied";
  const isStorage = ["upload", "url", "remove"].includes(op);
  if (isStorage) { // storage.rules: dart_video_sessions/<ownerUid>/<file>: owner reads/deletes, anyone signed in creates (new file, video, < 200 MB)
    const [folder] = name.split("/");
    if (op === "upload") return !name.includes("/") || !/^video\//.test(data?.type || "") ? DENY : null;
    return folder === uid ? null : DENY;
  }
  const isImage = !isStorage && name.includes("_i_");
  const sid = isImage ? name.split("_i_")[0] : name;
  const sess = docs.get(`dart_video_sessions/${sid}`);
  const member = !!sess && (sess.ownerUid === uid || sess.peerUid === uid);
  const live = !!sess && now < sess.createdAt + EXPIRY_MS;
  if (isImage) {
    if (!sess) return DENY;
    if (op === "set" || op === "update") return member && live && data?.code === sid ? null : DENY;
    return member ? null : DENY; // get / list / delete
  }
  if (op === "set") {
    const cur = docs.get(path);
    if (!cur) return ID_RE.test(name) && data.ownerUid === uid && data.peerUid === null && data.createdAt === now ? null : DENY;
    return DENY; // overwrite of an existing session is an update in the rules; the app never does it
  }
  if (op === "get" || op === "list") return member ? null : DENY;
  if (op === "delete") return sess && sess.ownerUid === uid ? null : DENY;
  if (op === "update") {
    if (!sess) return "not-found";
    if (!live) return DENY;
    const next = { ...sess, ...data };
    for (const k of ["ownerUid", "createdAt", "code", "kind"]) if (next[k] !== sess[k]) return DENY;
    if (!(member || next.peerUid === uid)) return DENY;
    if (!(next.peerUid === sess.peerUid || (sess.peerUid == null && next.peerUid === uid))) return DENY;
    return null;
  }
  return null;
}
