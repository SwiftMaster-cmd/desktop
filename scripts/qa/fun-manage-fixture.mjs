// Real chat screen with Switch / memories / music data: open the entertainment overlay and tap inside it like the owner does.
// The view frames are made same-origin here (sandbox dropped) only so the test can click real buttons inside them.
import { mountClaudeTerminal } from '/claude-terminal.mjs';
const r = window.__fun = { errors: [], posts: [] };
addEventListener('error', (e) => r.errors.push(e.message));
addEventListener('unhandledrejection', (e) => r.errors.push(String(e.reason)));
const setA = Element.prototype.setAttribute; Element.prototype.setAttribute = function (k, v) { if (this.tagName === 'IFRAME' && k === 'sandbox') return; return setA.call(this, k, v); };
const realFetch = globalThis.fetch, now = Date.now();
const iso = (o) => { const d = new Date(now - o * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const json = (d) => new Response(JSON.stringify(d), { headers: { 'content-type': 'application/json' } });
const PH = ['11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222'];
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkaPhfDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
globalThis.fetch = async (url, o) => { url = String(url);
  if (o?.method === 'POST' && url.startsWith('/local/')) { r.posts.push([url, JSON.parse(o.body || '{}')]); return json({ ok: true }); }
  if (url.includes('/local/nintendo/play')) return json({ daily: [{ date: iso(0), name: 'Fortnite', minutes: 47 }, { date: iso(1), name: 'Mario Kart', minutes: 30 }], titles: [{ name: 'Fortnite', minutes: 900, lastPlayed: new Date(now).toISOString() }, { name: 'Minecraft', minutes: 6240, lastPlayed: new Date(now - 9 * 864e5).toISOString() }, { name: 'Zelda', minutes: 3000, lastPlayed: new Date(now - 20 * 864e5).toISOString() }] });
  if (url.includes('/local/photos/api/memories')) return json({ date: iso(0), groups: [{ yearsAgo: 2, year: 2024, count: 2, items: PH.map((id) => ({ id })) }] });
  if (url.includes('/local/photos/thumb/')) return new Response(Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0)), { headers: { 'content-type': 'image/png' } });
  if (url.includes('/local/fortnite/log')) { const M = (matches, kills, wins = 0) => ({ matches, kills, wins, time: matches * 8, rank: 'BRONZE I' }), ago = (h) => new Date(now - h * 3600e3).toISOString();
    const E = [{ at: ago(2), switchMin: 16900, modes: { br: M(20, 62, 1), reload: M(4, 18) }, delta: { br: { matches: 3, kills: 12, wins: 1, time: 24, kpm: 4, kpmBefore: 3, trend: 'up' }, reload: { matches: 4, kills: 18, wins: 0, time: 32, kpm: 4.5, kpmBefore: null, trend: 'new' } } },
      { at: ago(26), switchMin: 16820, modes: { br: M(17, 50), reload: M(0, 0) }, delta: { br: { matches: 6, kills: 17, wins: 0, time: 48, kpm: 2.83, kpmBefore: 3, trend: 'down' } } },
      { at: ago(50), switchMin: 16764, modes: { br: M(11, 33), reload: M(0, 0) }, delta: null }];
    return json({ player: 'WizardKhan44337', latest: E[0], entries: E, waitingForSite: false, lastReadAt: ago(2) }); }
  if (url.includes('/local/music/api/albums')) return json({ albums: [{ artist: 'Witt Lowry', plays: 71 }, { artist: 'NF', plays: 40 }] });
  if (url.includes('/local/health/') || url.includes('/local/notify/glance')) return json({});
  if (!url.startsWith('/local/') && !url.startsWith('/coop/')) return realFetch(url, o);
  if (url.includes('/door/')) return json({ guests: [], pending: [] });
  return json({ tasks: [], sessions: [], messages: [], available: true, me: 'owner', names: { owner: 'Bossman' }, presence: {} }); };
localStorage.clear();
globalThis.EventSource = class { close() {} };
const ui = mountClaudeTerminal({ toast() {}, root: document.querySelector('#claude-screen') });
ui.setView('claude');
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const doc = () => document.querySelector('.ct-glance-dock iframe')?.contentDocument;
const openFun = async () => { document.querySelector('.ct-isl-gl[data-k="fun"] .ct-isl-mu-main')?.click(); for (let i = 0; i < 30 && !doc()?.querySelector('.fv'); i++) await wait(100); return doc(); };
const tap = (d, sel) => { const x = d?.querySelector(sel); x?.click(); return !!x; };
const vis = (d, sel) => { const x = d?.querySelector(sel); return !!x && x.getBoundingClientRect().height > 0; };
const funPillTexts = []; setInterval(() => { const t = document.querySelector('.ct-isl-gl[data-k="fun"] .ct-isl-mu-t')?.textContent; if (t && !funPillTexts.includes(t)) funPillTexts.push(t); }, 100);
(async () => {
  try {
    await wait(4200); // the island's music player has preloaded tucked by now (2.5s + idle), as in the app
    r.preloaded = !!document.querySelector('.ct-music-dock:not(.ct-glance-dock)');
    let d = await openFun(); r.opened = !!d?.querySelector('.fv');
    const gc = d?.querySelector('[data-fv="fv-g"]'); r.gamingCard = !!gc && /^Gaming/.test(gc.textContent.trim()) && /Fortnite 80 kills/.test(gc.textContent) && !d.querySelector('[data-fv="fv-s"],[data-fv="fv-f"]');
    tap(d, '[data-fv="fv-g"]'); await wait(80); const ov = d.querySelector('[data-gmode="all"]');
    r.gamingOverview = vis(d, '[data-gmode="all"]') && ov.querySelectorAll('.fn-t').length === 6 && /Fortnite kills/.test(ov.textContent) && /This week by game/.test(ov.textContent) && ov.querySelectorAll('rect').length >= 14;
    r.fnCard = tap(d, '[data-gm="Fortnite"]'); await wait(60); const fp = d.querySelector('[data-gmode="Fortnite"]');
    r.fnPanel = !fp.hidden && ov.hidden && /Battle Royale/.test(fp.textContent) && /\+7 matches · \+30 kills · \+1 win/.test(fp.textContent);
    r.fnChips = tap(d, '[data-fnm="br"]'); await wait(60);
    r.fnModeSwitch = !d.querySelector('[data-fnmode="br"]').hidden && d.querySelector('[data-fnmode="all"]').hidden && /20/.test(d.querySelector('[data-fnmode="br"]').textContent);
    r.fnTrend = !!fp.querySelector('polyline') && fp.querySelectorAll('circle').length === 2;
    r.fnBars = fp.querySelectorAll('rect').length === 14;
    const ss = fp.querySelectorAll('details.fn-s'); r.fnSessions = ss.length === 2 && ss[0].open && /kills\/hr/.test(ss[0].textContent) && /Reload/.test(ss[0].textContent);
    r.fnInsights = /Best session:.*30 kills/.test(d.querySelector('.fn-ins')?.textContent || '');
    tap(d, '[data-gm="all"]'); await wait(60); tap(d, '[data-fv="fv-g"]'); await wait(80);
    // cards unfold, a second tap folds again
    r.tapSwitch = tap(d, '[data-fv="fv-g"]'); await wait(80); r.switchOpen = vis(d, '.fv-p-fv-g');
    tap(d, '[data-fv="fv-g"]'); await wait(80); r.switchFolded = !vis(d, '.fv-p-fv-g');
    // manage: hide a game from picks, keep it out after reload
    tap(d, '[data-fv="fv-g"]'); await wait(80);
    r.hideGame = tap(d, '[data-act="hide-game"][data-id="Minecraft"]'); await wait(300);
    r.gameHiddenStored = JSON.parse(localStorage.getItem('ct-fun-hide') || '[]').includes('Minecraft');
    r.gameRowGone = !d.querySelector('[data-act="hide-game"][data-id="Minecraft"]');
    // memories: tap a photo → it opens big with actions
    tap(d, '[data-fv="fv-m"]'); await wait(80);
    r.tapPhoto = tap(d, `[data-photo="${PH[0]}"]`); await wait(80); r.photoBig = vis(d, '.fv-big');
    r.fav = tap(d, `[data-act="fav-photo"][data-id="${PH[0]}"]`); await wait(200);
    r.hidePhoto = tap(d, `[data-act="hide-photo"][data-id="${PH[0]}"]`); await wait(300);
    r.photoGone = !d.querySelector(`[data-photo="${PH[0]}"]`);
    // island cycle: switch Music off from the overlay
    r.cycleToggle = tap(d, '[data-act="kind"][data-id="music"]'); await wait(200);
    r.musicOffStored = JSON.parse(localStorage.getItem('ct-fun-off') || '[]').includes('music');
    // music: play opens the player visibly even though it was preloaded tucked
    tap(d, '[data-act="kind"][data-id="music"]'); await wait(200);
    tap(d, '[data-fv="fv-u"]'); await wait(80);
    r.play = tap(d, '[data-act="play"][data-id="NF"]'); await wait(500);
    const md = document.querySelector('.ct-music-dock:not(.ct-glance-dock)');
    r.dockShown = !!md && !md.classList.contains('is-tucked'); r.sheetClosed = !document.querySelector('.ct-glance-dock');
  } catch (e) { r.errors.push('fixture: ' + e.message); }
  r.pills = funPillTexts; r.fnInCycle = funPillTexts.some((t) => /^Fortnite · \+7 matches · \+30 kills · \+1 win/.test(t));
  r.done = true;
})();
