// GIF search for People rooms, through the room's own server proxy (the GIPHY key never reaches the browser).
export const GIPHY_ATTRIBUTION_URL = new URL("./giphy-powered.png", import.meta.url).href;
export function createGiphyClient({ base, query = "" }) {
  const sep = query ? "&" : "?";
  const get = async (path, params, signal) => {
    const r = await fetch(`${base}/gifs/${path}${query}${sep}${params}`, { cache: "no-store", signal }), d = await r.json();
    if (!r.ok) throw new Error(d.error || "GIFs are unavailable."); return d;
  };
  return {
    search: (q, { signal } = {}) => get("search", new URLSearchParams({ q }), signal),
    resolve: (ids) => get("resolve", new URLSearchParams({ ids: ids.join(",") })),
  };
}
