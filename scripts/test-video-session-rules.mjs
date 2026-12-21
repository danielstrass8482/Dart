/**
 * Checks the dart_video_sessions blocks of firestore.rules + storage.rules against the
 * Firebase emulators (no deploy, no real project). Not part of `npm test` (needs Java and
 * the emulators, which are not repo dependencies).
 *
 *   firebase emulators:start --only firestore,storage --project demo-dart-rules   (rules paths in a temp firebase.json)
 *   RT_MODULES=<dir with node_modules/@firebase/rules-unit-testing + firebase> \
 *     FS_PORT=8085 ST_PORT=9195 node scripts/test-video-session-rules.mjs
 */
import fs from "node:fs";
import { createRequire } from "node:module";
const req = createRequire(process.env.RT_MODULES + "/");
const { initializeTestEnvironment, assertSucceeds, assertFails } = req("@firebase/rules-unit-testing");
const fsx = req("firebase/firestore"), stx = req("firebase/storage");
const CODE = "ABCDEFGHJKLMNPQRSTUV", CODE2 = "ZZZZZZZZZZZZZZZZZZZZ";
let bad = 0;
const t = async (name, p, want) => {
  try { await (want ? assertSucceeds(p) : assertFails(p)); console.log("  ok  ", name); }
  catch (e) { bad++; console.log("  FAIL", name, "-", String(e.message).slice(0, 120)); }
};
const env = await initializeTestEnvironment({
  projectId: "demo-dart-rules",
  firestore: { host: "127.0.0.1", port: +process.env.FS_PORT, rules: fs.readFileSync("firestore.rules", "utf8") },
  storage: { host: "127.0.0.1", port: +process.env.ST_PORT, rules: fs.readFileSync("storage.rules", "utf8") },
});
const H = 3600 * 1000;
const seed = async (id, over = {}) => env.withSecurityRulesDisabled(async (c) => {
  await fsx.setDoc(fsx.doc(c.firestore(), "dart_video_sessions", id), { code: id, kind: "camera", ownerUid: "owner", peerUid: null, status: "waiting", createdAt: fsx.Timestamp.fromMillis(Date.now() - 1000), ...over });
});
const db = (uid) => (uid ? env.authenticatedContext(uid) : env.unauthenticatedContext()).firestore();
const stg = (uid) => (uid ? env.authenticatedContext(uid) : env.unauthenticatedContext()).storage();
const S = (d, id = CODE) => fsx.doc(d, "dart_video_sessions", id);
const bytes = new Uint8Array([1, 2, 3]);

console.log("— create");
await env.clearFirestore();
await t("owner creates session (peerUid null, createdAt = server time)", fsx.setDoc(S(db("owner")), { code: CODE, ownerUid: "owner", peerUid: null, status: "waiting", createdAt: fsx.serverTimestamp() }), true);
await t("create with someone else as owner denied", fsx.setDoc(S(db("evil"), CODE2), { ownerUid: "owner", peerUid: null, createdAt: fsx.serverTimestamp() }), false);
await t("create with peerUid pre-set denied", fsx.setDoc(S(db("evil"), CODE2), { ownerUid: "evil", peerUid: "evil", createdAt: fsx.serverTimestamp() }), false);
await t("create with short (guessable) id denied", fsx.setDoc(S(db("owner"), "AB12"), { ownerUid: "owner", peerUid: null, createdAt: fsx.serverTimestamp() }), false);
await t("create with client-chosen createdAt denied", fsx.setDoc(S(db("owner"), CODE2), { ownerUid: "owner", peerUid: null, createdAt: fsx.Timestamp.fromMillis(Date.now() + 99 * H) }), false);
await t("create unauthenticated denied", fsx.setDoc(S(db(null), CODE2), { ownerUid: "x", peerUid: null, createdAt: fsx.serverTimestamp() }), false);

console.log("— access");
await env.clearFirestore(); await seed(CODE);
await t("owner reads", fsx.getDoc(S(db("owner"))), true);
await t("stranger cannot read before joining", fsx.getDoc(S(db("evil"))), false);
await t("stranger cannot write without joining", fsx.updateDoc(S(db("evil")), { status: "x" }), false);
await t("stranger cannot join as someone else", fsx.updateDoc(S(db("evil")), { peerUid: "phone" }), false);
await t("phone joins (peerUid = own uid + status)", fsx.updateDoc(S(db("phone")), { peerUid: "phone", status: "connected", cameraId: "c" }), true);
await t("joined phone reads", fsx.getDoc(S(db("phone"))), true);
await t("joined phone writes", fsx.updateDoc(S(db("phone")), { cam: { state: "play" } }), true);
await t("owner writes", fsx.updateDoc(S(db("owner")), { tablet: { on: true } }), true);
await t("third user cannot join (peer already set)", fsx.updateDoc(S(db("evil")), { peerUid: "evil" }), false);
await t("third user cannot read", fsx.getDoc(S(db("evil"))), false);
await t("third user cannot write", fsx.updateDoc(S(db("evil")), { status: "x" }), false);
await t("third user cannot delete", fsx.deleteDoc(S(db("evil"))), false);
await t("peer cannot swap peerUid", fsx.updateDoc(S(db("phone")), { peerUid: "evil" }), false);
await t("owner cannot swap peerUid", fsx.updateDoc(S(db("owner")), { peerUid: "evil" }), false);
await t("peer cannot change ownerUid", fsx.updateDoc(S(db("phone")), { ownerUid: "phone" }), false);
await t("nobody can extend createdAt", fsx.updateDoc(S(db("owner")), { createdAt: fsx.serverTimestamp() }), false);
await t("unauthenticated read denied", fsx.getDoc(S(db(null))), false);
await t("unauthenticated write denied", fsx.updateDoc(S(db(null)), { status: "x" }), false);
await t("collection list by a stranger denied", fsx.getDocs(fsx.collection(db("evil"), "dart_video_sessions")), false);
await t("peer cannot delete", fsx.deleteDoc(S(db("phone"))), false);

console.log("— temporary images");
const I = (d, id = "1-1", code = CODE) => fsx.doc(d, "dart_video_sessions", `${code}_i_${id}`);
const img = { code: CODE, img: fsx.Bytes.fromUint8Array(bytes), w: 1, h: 1 };
await t("peer writes temp image", fsx.setDoc(I(db("phone")), img), true);
await t("owner reads temp image", fsx.getDoc(I(db("owner"))), true);
await t("third user cannot read temp image", fsx.getDoc(I(db("evil"))), false);
await t("third user cannot write temp image", fsx.setDoc(I(db("evil"), "2-2"), img), false);
await t("third user cannot overwrite temp image", fsx.setDoc(I(db("evil")), img), false);
await t("third user cannot delete temp image", fsx.deleteDoc(I(db("evil"))), false);
await t("unauthenticated cannot read temp image", fsx.getDoc(I(db(null))), false);
await t("temp image of a non-existing session denied", fsx.setDoc(I(db("phone"), "1-1", CODE2), { ...img, code: CODE2 }), false);
await t("temp image with foreign code field denied", fsx.setDoc(I(db("phone"), "3-3"), { ...img, code: CODE2 }), false);
await t("a temp-image-shaped id cannot be created as a session", fsx.setDoc(fsx.doc(db("evil"), "dart_video_sessions", `${CODE2}_i_x`), { ownerUid: "evil", peerUid: null, createdAt: fsx.serverTimestamp() }), false);
await t("owner deletes temp image", fsx.deleteDoc(I(db("owner"))), true);
await t("owner deletes session", fsx.deleteDoc(S(db("owner"))), true);

console.log("— expiry");
await env.clearFirestore(); await seed(CODE, { createdAt: fsx.Timestamp.fromMillis(Date.now() - 13 * H) });
await t("expired: phone cannot join", fsx.updateDoc(S(db("phone")), { peerUid: "phone" }), false);
await t("expired: owner cannot write", fsx.updateDoc(S(db("owner")), { status: "x" }), false);
await t("expired: owner can still delete (cleanup)", fsx.deleteDoc(S(db("owner"))), true);
await seed(CODE, { createdAt: fsx.Timestamp.fromMillis(Date.now() - 11 * H), peerUid: "phone" });
await t("11 h old: still usable", fsx.updateDoc(S(db("phone")), { status: "x" }), true);

console.log("— storage clips (folder = tablet owner's uid)");
await env.clearStorage();
const meta = { contentType: "video/mp4" };
const clip = (s, id = CODE, ext = "mp4", owner = "owner") => stx.ref(s, `dart_video_sessions/${owner}/${id}.${ext}`);
await t("phone (other uid) creates a clip in the owner folder", stx.uploadBytes(clip(stg("phone")), bytes, meta), true);
await t("owner downloads clip", stx.getDownloadURL(clip(stg("owner"))), true);
await t("phone creates webm", stx.uploadBytes(clip(stg("phone"), CODE, "webm"), bytes, { contentType: "video/webm" }), true);
await t("third user cannot download", stx.getDownloadURL(clip(stg("evil"))), false);
await t("the uploading phone cannot download it back either", stx.getDownloadURL(clip(stg("phone"))), false);
await t("third user cannot overwrite an existing clip", stx.uploadBytes(clip(stg("evil")), bytes, meta), false);
await t("third user cannot delete", stx.deleteObject(clip(stg("evil"))), false);
await t("unauthenticated cannot download", stx.getDownloadURL(clip(stg(null))), false);
await t("unauthenticated cannot upload", stx.uploadBytes(clip(stg(null), CODE2), bytes, meta), false);
await t("non-video content type denied", stx.uploadBytes(clip(stg("phone"), CODE2), bytes, { contentType: "text/html" }), false);
await t("legacy flat path dart_video_sessions/<code>.mp4 denied", stx.uploadBytes(stx.ref(stg("phone"), `dart_video_sessions/${CODE2}.mp4`), bytes, meta), false);
await t("owner deletes clip", stx.deleteObject(clip(stg("owner"))), true);
await t("owner deletes webm clip", stx.deleteObject(clip(stg("owner"), CODE, "webm")), true);

await env.cleanup();
console.log(bad ? `\n${bad} FAILED` : "\nvideo-session rules: all passed");
process.exit(bad ? 1 : 0);
