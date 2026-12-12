// "Continue with Google" for level-up members on the guest door: signs in with the Desktop's Firebase project
// (Google provider), hands the one-time ID token to the door server to verify, then signs back out of Firebase here.
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.5.0/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from "https://www.gstatic.com/firebasejs/12.5.0/firebase-auth.js";
let auth = null;
export async function googleToken() {
  auth ??= getAuth(initializeApp(await (await fetch("/door/firebase-config.json")).json(), "door"));
  const r = await signInWithPopup(auth, new GoogleAuthProvider());
  const token = await r.user.getIdToken();
  await signOut(auth).catch(() => {});
  return token;
}
export const googleError = (e) => (/unauthorized-domain/.test(e?.code ?? e?.message ?? "") ? "Google sign-in isn't switched on for this address yet." : /popup-closed|cancelled/.test(e?.code ?? "") ? "" : (e?.message ?? "Google sign-in failed."));
