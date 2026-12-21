/**
 * video-session-rules.live.mjs — LIVE check of the dart_video_sessions rules (Firestore + Storage)
 * with three guest accounts (owner = tablet, peer = phone, stranger). Writes only temporary
 * session/image/clip objects and deletes them again; no game data.
 * Needs the firebase JS SDK (v10+) — RT_MODULES=<dir with node_modules/firebase>.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
const req = createRequire((process.env.RT_MODULES || process.cwd()) + "/");
const { initializeApp } = req("firebase/app"), A = req("firebase/auth"), F = req("firebase/firestore"), S = req("firebase/storage");
const html = fs.readFileSync("index.html", "utf8");
const cfg = Function(`${html.match(/const firebaseConfig = \{[\s\S]*?\};/)[0]}; return firebaseConfig;`)();
let bad = 0;
const t = async (name, p, want) => {
  const r = await p.then(() => true, () => false);
  if (r === want) console.log("  ok  ", name); else { bad++; console.log("  FAIL", name); }
};
const who = async (n) => {
  const app = initializeApp(cfg, n), auth = A.getAuth(app);
  await A.signInAnonymously(auth);
  return { uid: auth.currentUser.uid, db: F.getFirestore(app), st: S.getStorage(app) };
};
const [o, p, e] = [await who("owner"), await who("peer"), await who("stranger")];
const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", code = Array.from({ length: 20 }, () => abc[Math.floor(Math.random() * 32)]).join("");
const sess = (u) => F.doc(u.db, "dart_video_sessions", code), img = (u) => F.doc(u.db, "dart_video_sessions", `${code}_i_1-1`);
const clip = (u) => S.ref(u.st, `dart_video_sessions/${o.uid}/${code}.mp4`); // folder = tablet owner
try {
  await t("owner creates session", F.setDoc(sess(o), { code, kind: "camera", ownerUid: o.uid, peerUid: null, status: "waiting", ts: Date.now(), createdAt: F.serverTimestamp() }), true);
  await t("stranger cannot read before joining", F.getDoc(sess(e)), false);
  await t("peer joins", F.updateDoc(sess(p), { peerUid: p.uid, status: "connected" }), true);
  await t("peer reads", F.getDoc(sess(p)), true);
  await t("stranger cannot join (peer set)", F.updateDoc(sess(e), { peerUid: e.uid }), false);
  await t("stranger cannot read session", F.getDoc(sess(e)), false);
  await t("stranger cannot write session", F.updateDoc(sess(e), { status: "x" }), false);
  await t("peer writes temp image", F.setDoc(img(p), { code, img: F.Bytes.fromUint8Array(new Uint8Array([1, 2])), w: 1, h: 1, ts: Date.now() }), true);
  await t("owner reads temp image", F.getDoc(img(o)), true);
  await t("stranger cannot read temp image", F.getDoc(img(e)), false);
  await t("stranger cannot write temp image", F.setDoc(F.doc(e.db, "dart_video_sessions", `${code}_i_2-2`), { code }), false);
  await t("peer uploads clip into the owner folder", S.uploadBytes(clip(p), new Uint8Array([0, 1, 2]), { contentType: "video/mp4" }), true);
  await t("owner downloads clip", S.getBytes(clip(o)), true);
  await t("stranger cannot download clip", S.getBytes(clip(e)), false);
  await t("peer cannot download it back", S.getBytes(clip(p)), false);
  await t("stranger cannot overwrite clip", S.uploadBytes(clip(e), new Uint8Array([9]), { contentType: "video/mp4" }), false);
  await t("stranger cannot delete clip", S.deleteObject(clip(e)), false);
  await t("non-video upload denied", S.uploadBytes(S.ref(p.st, `dart_video_sessions/${o.uid}/${code}.txt`), new Uint8Array([0]), { contentType: "text/plain" }), false);
} finally {
  await F.deleteDoc(img(o)).catch(() => {}); await S.deleteObject(clip(o)).catch(() => {}); await F.deleteDoc(sess(o)).catch(() => {});
  await t("cleanup: session gone", F.getDoc(sess(o)).then((d) => { if (d.exists()) throw 0; }, () => {}), true); // a deleted session reads as permission-denied
}
console.log(bad ? `\n${bad} FAILED` : "\nvideo-session live rules: all passed");
process.exit(bad ? 1 : 0);
