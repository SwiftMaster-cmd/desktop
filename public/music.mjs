// Music tool screen: a status line and a button into the full player at /local/music (your own library on Navidrome).
const el = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };
export function mountMusic({ toast } = {}) {
  const root = document.querySelector('#music-screen');
  let active = false, epoch = 0;
  async function load() {
    const e = epoch, status = root.querySelector('#music-status'), tiles = root.querySelector('#music-recent');
    try {
      const r = await fetch('/local/music/api/status', { cache: 'no-store' }), s = await r.json().catch(() => ({}));
      if (e !== epoch || !active) return;
      if (!r.ok) throw new Error(s.error || 'Music runs on your laptop or your Tailscale address.');
      if (!s.connected) { status.textContent = 'Not connected yet. Open Music and sign in once.'; return; }
      status.textContent = s.songs ? s.songs + ' songs' + (s.scanning ? ' · scanning' : '') : 'No music yet. Open Music and tap Upload.';
      const a = await (await fetch('/local/music/api/albums?type=recent', { cache: 'no-store' })).json();
      if (e !== epoch || !active) return;
      tiles.replaceChildren(...(a.albums ?? []).slice(0, 8).map((al) => { const link = el('a', al.name || 'Untitled', 'button secondary'); link.href = '/local/music?album=' + encodeURIComponent(al.id); return link; }));
    } catch (err) { if (e === epoch && active) status.textContent = err.message; }
  }
  function render() {
    root.replaceChildren();
    const header = el('header', undefined, 'dev-header'), open = el('a', 'Open Music', 'button primary');
    open.href = '/local/music'; open.id = 'music-open'; header.append(open, el('h2', 'Music'));
    const status = el('p', 'Checking…', 'muted'); status.id = 'music-status'; status.setAttribute('role', 'status');
    const recent = el('div', undefined, 'photo-results'); recent.id = 'music-recent';
    root.append(header, status, recent, el('p', 'Your own library, played from this laptop. Ask in chat to play, search, add songs or make playlists.', 'muted'));
  }
  return {
    setView(view) {
      const next = view === 'music'; root.hidden = !next;
      if (next && !active) { active = true; render(); load(); } else if (!next && active) { active = false; epoch++; }
    },
  };
}
