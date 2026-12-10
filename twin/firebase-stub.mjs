// Stands in for client/firebase.mjs in the twin: same surface, answered by the in-page shim.
export async function firebaseApi(path, options = {}) {
  try { return await call(path, options); }
  catch (e) { if (globalThis.__TWIN_DEV__) fetch("/__miss", { method: "POST", body: `API-ERR ${path} ${e?.stack || e}` }); throw e; }
}
async function call(path, options) {
  const r = await fetch(path, { method: options.method ?? "GET", headers: { "content-type": "application/json" }, ...(options.body ? { body: typeof options.body === "string" ? options.body : JSON.stringify(options.body) } : {}) });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(out.error ?? "Demo request failed."); e.status = r.status; throw e; }
  return out;
}
export async function signInWithGoogle() { return { authenticated: true }; }
export function subscribeToIdentity(cb) { cb?.({ email: "demo@example.com", displayName: "Demo" }); return () => {}; }
export async function linkChatGPTAccount() { return { ok: false, error: "Not available in the demo." }; }
