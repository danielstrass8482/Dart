/**
 * firebase-stubs.mjs — stand-ins for the Firebase SDK modules in offline tests.
 * Documents/files go to window.__backend (phone-video), addDoc() is recorded in
 * window.__added (coach-picker). STORAGE is the fake download URL prefix.
 */
export const firebaseStubs = (STORAGE) => ({
  app: `export const initializeApp = () => ({});`,
  "app-check": `export const initializeAppCheck = () => ({}); export class CustomProvider {} export class ReCaptchaV3Provider {}
    export const getToken = async () => ({ token: "stub" });`,
  auth: `
    const auth = { config: {}, currentUser: null, async authStateReady() {}, async signOut() {} };
    auth.currentUser = window.__stubUser || null;
    const listeners = [];
    export const getAuth = () => auth;
    export const onAuthStateChanged = (a, cb) => { listeners.push(cb); setTimeout(() => cb(auth.currentUser), 0); };
    export const inMemoryPersistence = "memory";
    export const setPersistence = async (a, p) => { (window.__authLog ||= []).push("persistence:" + p); };
    export const signInAnonymously = async () => {
      (window.__authLog ||= []).push("anonymous");
      auth.currentUser = { uid: "guest", isAnonymous: true, providerData: [] };
      listeners.forEach(cb => cb(auth.currentUser));
    };
    export class GoogleAuthProvider {} export class EmailAuthProvider {}
    export const signInWithPopup = async () => {}, signInWithRedirect = async () => {}, getRedirectResult = async () => null,
      signInWithCredential = async () => {}, createUserWithEmailAndPassword = async () => {}, signInWithEmailAndPassword = async () => {},
      sendPasswordResetEmail = async () => {}, sendEmailVerification = async () => {}, updateProfile = async () => {},
      linkWithCredential = async () => {}, deleteUser = async () => {}, reauthenticateWithPopup = async () => {};`,
  firestore: `
    import { getAuth } from "./firebase-auth.js";
    const call = async (op, path, data) => {
      const r = await window.__backend(op, path, data ?? null, !!getAuth().currentUser);
      if (r.error) throw new Error(r.error);
      return r.data;
    };
    const snap = d => ({ exists: () => d != null, data: () => d });
    export const getFirestore = () => ({});
    export const doc = (db, ...p) => ({ path: p.join("/") });
    export const collection = doc, query = c => c, where = () => null, orderBy = () => null, limit = () => null, startAfter = () => null;
    export const getDoc = async r => snap(await call("get", r.path));
    export const getDocs = async () => ({ docs: [], size: 0, empty: true, forEach() {} });
    export const addDoc = async (r, d) => { (window.__added ||= []).push({ path: r.path, data: d }); return { id: "x" }; };
    export const setDoc = (r, d) => call("set", r.path, d);
    export const updateDoc = (r, d) => call("update", r.path, d);
    export const deleteDoc = r => call("delete", r.path);
    export function onSnapshot(r, cb) {
      let last;
      const timer = setInterval(async () => {
        const d = await call("get", r.path).catch(() => null);
        if (JSON.stringify(d) !== last) { last = JSON.stringify(d); cb(snap(d)); }
      }, 100);
      return () => clearInterval(timer);
    }`,
  storage: `
    import { getAuth } from "./firebase-auth.js";
    const call = async (op, path, data) => {
      const r = await window.__backend(op, path, data ?? null, !!getAuth().currentUser);
      if (r.error) throw new Error(r.error);
      return r.data;
    };
    export const getStorage = () => ({});
    export const ref = (s, path) => ({ path });
    export async function uploadBytes(r, blob, meta) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let bin = ""; for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode(...bytes.subarray(i, i + 32768));
      await call("upload", r.path, { b64: btoa(bin), type: meta.contentType, blobType: blob.type });
    }
    export async function getDownloadURL(r) { await call("url", r.path); return "${STORAGE}" + r.path; }
    export const deleteObject = r => call("remove", r.path);
    export const listAll = async () => ({ items: [], prefixes: [] });`,
});
