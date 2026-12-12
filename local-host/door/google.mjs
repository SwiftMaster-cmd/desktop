// "Continue with Google" for level-up members on the guest door: signs in with the Desktop's Firebase project
// (Google provider), hands the one-time ID token to the door server to verify, then signs back out of Firebase here.
// prepareGoogle() loads everything BEFORE the tap, so the popup opens inside the tap itself (iPhone Safari blocks
// popups opened after any wait, which leaves the sign-in stuck loading).
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.5.0/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from "https://www.gstatic.com/firebasejs/12.5.0/firebase-auth.js";
let auth = null;
export async function prepareGoogle() { auth ??= getAuth(initializeApp(await (await fetch("/door/firebase-config.json")).json(), "door")); return auth; }
/** Call synchronously from the click handler, after prepareGoogle() has finished. */
export function googleToken() {
  if (!auth) return Promise.reject(new Error("Google sign-in is still loading. Tap again in a second."));
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error("Google sign-in didn't finish. Allow pop-ups for this site and try again.")), 120_000));
  return Promise.race([signInWithPopup(auth, new GoogleAuthProvider()), timeout]).then(async (r) => { const token = await r.user.getIdToken(); await signOut(auth).catch(() => {}); return token; });
}
export const googleError = (e) => (/unauthorized-domain/.test(e?.code ?? e?.message ?? "") ? "Google sign-in isn't switched on for this address yet." : /popup-blocked/.test(e?.code ?? "") ? "Your browser blocked the Google window. Allow pop-ups for this site and tap again." : /popup-closed|cancelled/.test(e?.code ?? "") ? "" : (e?.message ?? "Google sign-in failed."));
