import './light.mjs';
import { startTvMode } from './tv-mode.mjs';
startTvMode();
import {mountPhotos} from './photos.mjs';
import {mountMusic} from './music.mjs';
let photosUI,musicUI;
import {mountCognitiveOperations} from './cognitive-operations.mjs';
let cognitiveUI;
import {mountOnePay} from './onepay.mjs';
let onepayUI;
import {mountHeartbeat} from './intelligence-heartbeat.mjs';
let heartbeatUI;
import {mountCompositions} from './compositions.mjs';
let compositionUI;
import {getDesktopTools, registeredViews} from '../src/desktop-views.mjs';
import {mountDevelopment} from './development.mjs';
let developmentUI;
import {mountEnvironments} from './environments.mjs';
let environmentsUI;
import {mountAISettings} from './ai-settings.mjs';
let aiSettingsUI;
import {mountIntelligence} from './intelligence.mjs';
let radarUI;
import {mountSidebarTools} from './sidebar-tools.mjs';
let sidebarTools;
import {mountContext} from './living-context.mjs';
import {mountIntegration} from './integration.mjs';
import {mountFoundations} from "./foundations.mjs";
import { mountConnections } from "./connections.mjs";
import { mountHome } from "./home-dashboard.mjs";
let homeUI;
import { mountClaudeTerminal } from "./claude-terminal.mjs";
import { mountNetStatus, reasonFor, isConnectionProblem } from "./net-status.mjs";
let claudeUI;
import {mountCodexChat} from "./codex-chat.mjs";
let codexUI;
import { mountNoteReader } from "./note-reader.mjs";
import { mountAppearance } from "./appearance.mjs";
import { mountMobileShell } from "./mobile.mjs";
let mobileShell;
import { mountOrganizer } from "./organizer.mjs";
let organizerUI;
import { mountPeople } from "./people.mjs";
import { startUxTracker } from "./ux-tracker.mjs";
import { digest as uxDigest, renderBoard as renderUxBoard, dayList as uxDays } from "./ux-digest.mjs";
import { NS as OPS_NS, collectLocal as opsLocal, collectApi as opsApi, writePart as opsWrite } from "./health-ops.mjs";
import { NS as NOTIFY_NS, armAct, takeParam as takeNotifyParam, oldKeys as notifyOldKeys } from "./ux-notify.mjs";
let peopleUI;
const firebaseMode =
  typeof __FIREBASE_DESKTOP__ !== "undefined" && __FIREBASE_DESKTOP__;
const firebaseClient = firebaseMode
  ? await import("../client/firebase.mjs")
  : null;
const firebaseApi = firebaseClient?.firebaseApi;
let stopRealtime = null;
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const paths = {
  edit: '<path d="m16 3 5 5-12 12-6 1 1-6zM14 5l5 5"/>',
  chevronLeft: '<path d="m14 6-6 6 6 6"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  palette: '<path d="M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1.4-3.4 1 1 0 0 1 .7-1.6H17a4 4 0 0 0 4-4c0-5-4-9-9-9Z"/><path d="M7 10h.01M10 6h.01M15 7h.01M6 14h.01" stroke-width="3"/>',
  phone: '<rect x="6" y="2" width="12" height="20" rx="3"/><path d="M10 5h4m-3 14h2"/>',
  cloud: '<path d="M7 18h11a4 4 0 0 0 .4-8 6.5 6.5 0 0 0-12.6-1A4.5 4.5 0 0 0 7 18Z"/>',

  orb: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5" fill="currentColor" stroke="none"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  home: '<path d="m3 10 9-7 9 7v11h-6v-7H9v7H3z"/>',
  // One distinct icon per tool.
  terminal: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7 9 3 3-3 3m5 0h5"/>',
  music: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
  chip: '<rect x="7" y="7" width="10" height="10" rx="2"/><path d="M10 3v4m4-4v4m-4 10v4m4-4v4M3 10h4m-4 4h4m10-4h4m-4 4h4"/>',
  wallet: '<rect x="3" y="6" width="18" height="14" rx="3"/><path d="M3 10h18M16 15h2"/>',
  pulse: '<path d="M3 12h4l2.5-6 5 12 2.5-6h4"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>',
  code: '<path d="m8 8-5 4 5 4m8-8 5 4-5 4M14 5l-4 14"/>',
  place: '<path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21Z"/><circle cx="12" cy="9.5" r="2.5"/>',
  radar: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><path d="m12 12 6-6"/>',
  spark: '<path d="M12 3c.6 4.2 2.8 6.4 7 7-4.2.6-6.4 2.8-7 7-.6-4.2-2.8-6.4-7-7 4.2-.6 6.4-2.8 7-7Z"/><path d="M19 17v4m-2-2h4"/>',
  plug: '<path d="M9 3v5m6-5v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4"/>',
  columns: '<path d="M3 21h18M5 21V11m4.67 10V11m4.66 10V11M19 21V11M2 11l10-7 10 7z"/>',
  chart: '<path d="M3 21h18M6 17v-5m5 5V7m5 10v-8m4 8V4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="m9 3-1 3-3 1-2 3 2 2-1 4 3 2 3-1 2 4 4-1 1-3 4-1 1-4-3-2 1-3-3-2-3 1z"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v5m10-5v5M3 11h18m-13 4h2m4 0h2m-8 3h2"/>',
  check: '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="m7 12 3 3 7-7"/>',
  harvest: '<path d="M12 21V9m0 6C3 16 3 8 3 8s9-1 9 7Zm0-4c9 1 9-8 9-8s-9-1-9 8Z"/>',
  note: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>',
  link: '<path d="m10 13 4-4m-6 6-1 1a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0m2 2 1-1a3.5 3.5 0 0 1 5 5l-4 4a3.5 3.5 0 0 1-5 0"/>',
  pin: '<path d="m15 3 6 6-3 1-3 5-3-1-5 5m0-12 5-3 1-3M7 7l10 10"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
  personal:
    '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
  minecraft:
    '<path d="m12 2 9 5-9 5-9-5 9-5Zm-9 5v10l9 5 9-5V7M12 12v10M7 4.8l10 5.4"/>',
  work: '<rect x="3" y="7" width="18" height="14" rx="2"/><path d="M8 7V3h8v4M3 12l9 4 9-4M12 13v4"/>',
  people:
    '<circle cx="9" cy="7" r="3"/><path d="M2 21v-3a7 7 0 0 1 14 0v3M17 4a3 3 0 0 1 0 6m3 11v-3a7 7 0 0 0-3-5"/>',
  shield:
    '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6z"/><path d="m8 12 3 3 5-6"/>',
  download: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5"/>',
  upload: '<path d="M12 16V4m-4 4 4-4 4 4M4 16v5h16v-5"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4m-4 4v3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  history: '<path d="M3 10a9 9 0 1 1 2 8M3 4v6h6m3-4v6l4 2"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  external: '<path d="M14 3h7v7m0-7L10 14M10 3H3v18h18v-7"/>',
  restore: '<path d="M3 5v6h6m-6 0a9 9 0 1 1 2 7"/>',
};
function icon(name) {
  return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${paths[name] || paths.note}</svg>`;
}
function hydrateIcons(root = document) {
  $$("[data-icon]", root).forEach((el) => {
    el.innerHTML = icon(el.dataset.icon);
  });
}
function node(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}
const workspaces = [
  {
    name: "Personal",
    icon: "personal",
    detail: "Ideas & everyday things",
    color: "#b6cfa3",
    bg: "#eef4e5",
    fg: "#77945e",
  },
  {
    name: "Minecraft",
    icon: "minecraft",
    detail: "Builds, plans & possibilities",
    color: "#a1c5c0",
    bg: "#eaf3ef",
    fg: "#678f81",
  },
  {
    name: "Work",
    icon: "work",
    detail: "Keep your work in order",
    color: "#dfbd8c",
    bg: "#faf2e3",
    fg: "#b28e55",
  },
  {
    name: "People",
    icon: "people",
    detail: "Notes on connection",
    color: "#c1b4d4",
    bg: "#f0ecf7",
    fg: "#9581b3",
  },
];
const colors = {
  blue: { color: "#adc3dc", bg: "#ecf2f8", fg: "#7898bb" },
  violet: { color: "#c2b4d7", bg: "#f1edf8", fg: "#9a84b7" },
  teal: { color: "#a2c6b6", bg: "#eaf3ed", fg: "#6d9d83" },
  amber: { color: "#ddc393", bg: "#faf3e5", fg: "#b49a67" },
  rose: { color: "#d9b3b6", bg: "#f9eef0", fg: "#b5878d" },
};
const state = {
  items: [],
  view: "home",
  kind: "all",
  search: "",
  sort: "updated",
  configured: false,
  editing: null,
  editorKind: "note",
  baseline: "",
  pendingImport: null,
};
let statsEpoch = 0;
let foundationsUI;
let integrationUI;
let contextUI;
let timelineUI;
let connectionsUI;
let readerUI;
let editorReturnId = null;
let savingItem = false;
let toastTimer;
function toast(message) {
  $("#toast").textContent = message;
  $("#toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $("#toast").hidden = true;
  }, 5000);
}
let netStatus = null; // site-wide connection bar (mounted before boot)
async function api(path, options = {}) {
  if (firebaseApi) {
    try {
      const out = await firebaseApi(path, options);
      netStatus?.ok();
      return out;
    } catch (error) {
      netStatus?.report(error);
      if (
        error.status === 401 &&
        !["/api/login", "/api/setup", "/api/reset"].includes(path)
      )
        showAuth(true);
      throw error;
    }
  }
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
    cache: "no-store",
  });
  const result = await response
    .json()
    .catch(() => ({ error: "The server returned an unreadable response." }));
  if (!response.ok) {
    if (response.status === 401 && !["/api/login", "/api/setup"].includes(path))
      showAuth(true);
    const error = new Error(
      result.error || "Something went wrong. Please try again.",
    );
    error.status = response.status;
    throw error;
  }
  return result;
}
function run(fn) {
  return async (...args) => {
    try {
      await fn(...args);
    } catch (error) {
      toast(error.message);
    }
  };
}
async function busy(button, fn) {
  button.disabled = true;
  try {
    return await fn();
  } finally {
    button.disabled = false;
  }
}
// The boot splash fades away instead of snapping off.
function endSplash() {
  const el = $("#loading"); if (!el || el.hidden) return;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) { el.hidden = true; return; }
  el.classList.add("is-done"); setTimeout(() => { el.hidden = true; }, 420);
}
function showAuth(configured) {
  photosUI?.lock();
  cognitiveUI?.lock();
  onepayUI?.lock();
  heartbeatUI?.lock();
  foundationsUI?.lock();
  contextUI?.lock();
  timelineUI?.lock();
  developmentUI?.lock();
  compositionUI?.lock();
  environmentsUI?.lock();
  aiSettingsUI?.lock();
  radarUI?.lock();
  connectionsUI?.lock();
  homeUI?.lock();
  claudeUI?.lock();
  codexUI?.lock();
  statsEpoch++;
  $("#stats-data").replaceChildren();
  $("#analytics-connections").replaceChildren();
  $("#stats-message").textContent = "Refresh to check your account.";
  readerUI?.close();
  editorReturnId = null;
  mobileShell?.setAuthenticated(false);
  peopleUI?.lock();
  organizerUI?.lock();
  state.configured = configured;
  $$("dialog[open]").forEach((dialog) => dialog.close());
  $("#desktop").hidden = true;
  endSplash();
  $("#auth-screen").hidden = false;
  $("#auth-title").textContent = configured
    ? "Open your desktop"
    : "Make yourself at home";
  $("#auth-kicker").textContent = configured ? "WELCOME HOME" : "A FRESH START";
  $("#auth-description").textContent = configured
    ? "Enter your password to pick up where you left off."
    : "Create a password to protect your new desktop. Use at least 10 characters.";
  $("#auth-submit").textContent = configured
    ? "Open desktop"
    : "Create my desktop";
  $("#password").autocomplete = configured
    ? "current-password"
    : "new-password";
  $("#password").minLength = configured ? 1 : 10;
  $("#confirm-password-wrap").hidden = configured;
  $("#confirm-password").required = !configured;
  $("#auth-error").textContent = "";
  $("#email-wrap").hidden = !firebaseMode;
  $("#email").required = firebaseMode;
  $("#firebase-auth-actions").hidden = !firebaseMode;
  if (firebaseMode) {
    $("#auth-title").textContent = configured
      ? "Open your desktop"
      : "Create your account";
    $("#auth-description").textContent = configured
      ? "Sign in to access your notes and shortcuts on any device."
      : "Use your email and a password with at least 10 characters.";
    $("#auth-submit").textContent = configured ? "Sign in" : "Create account";
    $("#auth-toggle").textContent = configured
      ? "Create an account"
      : "Already have an account? Sign in";
    $("#reset-password").hidden = !configured;
    $("#auth-note").textContent =
      "Your notes are saved to your Firebase account. Export a backup whenever you need one.";
  }
}
async function openDesktop() {
  await reload();
  if (firebaseClient?.subscribeToItems) {
    stopRealtime?.();
    stopRealtime = await firebaseClient.subscribeToItems(
      (items) => {
        state.items = items;
        render();
      },
      (error) => toast(error.message),
    );
  }
  $("#auth-screen").hidden = true;
  $("#desktop").hidden = false;
  endSplash();
  mobileShell?.setAuthenticated(true);
  heartbeatUI?.start();
  uxTracker ??= startUxTracker(() => state.view); // taps, screen time, errors, rage/dead taps → /local/store ux-*
  $("#password").value = "";
  $("#confirm-password").value = "";
  if(state.view === "analytics")$("#refresh-stats").click();
}
async function reload() {
  const result = await api("/api/items");
  state.items = result.items;
  render();
}
let uxTracker = null;
const knownViews = new Set([...registeredViews,...workspaces.map(s=>s.name)]);
const viewScroll = new Map();
function changeView(view, {fromHistory=false} = {}) {
  readerUI?.close();
  if(!knownViews.has(view))view="home";
  const main=$("#main-content");
  viewScroll.set(state.view,main.scrollTop);
  const changed=state.view!==view;
  state.view = view;
  uxTracker?.screen(view);
  try{localStorage.setItem("desktop.lastView",view);}catch{}
  state.search = "";
  $("#search").value = "";
  state.kind = "all";
  setMenu(false);
  $("#notes-browser").open = false;
  render();
  main.scrollTop=viewScroll.get(view)??0;
  if(changed)mobileShell?.transition();
  if(view === "analytics")$("#refresh-stats").click();
  if(!fromHistory){const url=new URL(location.href);url.searchParams.set("view",view);if(url.href!==location.href)history.pushState({desktopView:view},"",url);}
}
window.addEventListener("popstate",()=>{const view=new URL(location.href).searchParams.get("view")??"home";changeView(view,{fromHistory:true})});

function renderNav() {
  sidebarTools?.render();
  const active = state.items.filter((x) => !x.archived);
  $("#all-count").textContent = active.filter(i=>i.kind === "note").length;
  $("#pinned-count").textContent = active.filter((x) => x.pinned).length;
  $("#trash-count").textContent = state.items.filter((x) => x.archived).length;
  $$("[data-view]").forEach((el) => {
    const globalNav = el.closest("#sidebar");
    const noteViews = ["notes", "all", "pinned", "trash", ...workspaces.map(space=>space.name)];
    const selected = el.dataset.view === state.view || Boolean(globalNav && (
      (el.dataset.view === "notes" && noteViews.includes(state.view)) ||
      (el.dataset.view === "reminders" && state.view === "calendar") ||
      (el.dataset.view === "tools" && ["cognitive", "finance", "heartbeat", "compositions", "shortcuts", "harvest", "analytics", "connections", "search", "claude", "antigravity", "codex", "context", "development","environments", "timeline", "radar", "integration", "foundations"].includes(state.view))
    ));
    el.classList.toggle("active", selected);
    if (selected) el.setAttribute("aria-current", "page");
    else el.removeAttribute("aria-current");
  });
  $("#notes-browser-label").textContent = ({notes:"All notes",shortcuts:"Shortcuts",pinned:"Pinned",trash:"Trash",all:"Notes & shortcuts"})[state.view] || state.view;
  const nav = $("#workspace-nav");
  nav.replaceChildren();
  workspaces.forEach((space) => {
    const button = node("button", "collection-item");
    button.dataset.view = space.name;
    button.classList.toggle("active", state.view === space.name);
    if (state.view === space.name) button.setAttribute("aria-current", "page");
    const dot = node("span", "workspace-dot");
    dot.style.setProperty("--workspace-color", space.color);
    button.append(
      dot,
      node("span", "", space.name),
      node(
        "span",
        "nav-count",
        active.filter((x) => x.workspace === space.name).length,
      ),
    );
    nav.append(button);
  });
}
function renderWorkspaces() {
  const area = $("#workspace-cards");
  area.hidden = true;
  area.replaceChildren();
  workspaces.forEach((space) => {
    const button = node("button", "workspace-card");
    button.dataset.view = space.name;
    button.style.setProperty("--workspace-bg", space.bg);
    button.style.setProperty("--workspace-fg", space.fg);
    const top = node("div", "workspace-card-top");
    const mark = node("span", "workspace-card-icon");
    mark.innerHTML = icon(space.icon);
    const count = state.items.filter(
      (x) => !x.archived && x.workspace === space.name,
    ).length;
    top.append(
      mark,
      node("span", "", `${count} ${count === 1 ? "item" : "items"}`),
    );
    button.append(top, node("h3", "", space.name), node("p", "", space.detail));
    area.append(button);
  });
}
function filteredItems() {
  let items = state.items.filter((item) =>
    state.view === "trash" ? item.archived : !item.archived,
  );
  if (state.view === "pinned") items = items.filter((item) => item.pinned);
  if (workspaces.some((space) => space.name === state.view))
    items = items.filter((item) => item.workspace === state.view);
  if(state.view === "notes")items=items.filter(item=>item.kind === "note");
  if(state.view === "shortcuts")items=items.filter(item=>item.kind === "link");
  if (state.kind !== "all")
    items = items.filter((item) => item.kind === state.kind);
  const search = state.search.trim().toLowerCase();
  if (search)
    items = items.filter((item) =>
      `${item.title}\n${item.content}\n${item.workspace}`
        .toLowerCase()
        .includes(search),
    );
  return items.sort((a, b) => {
    if (state.view !== "trash" && a.pinned !== b.pinned)
      return a.pinned ? -1 : 1;
    if (state.sort === "title") return a.title.localeCompare(b.title);
    return String(
      b[state.sort === "created" ? "createdAt" : "updatedAt"],
    ).localeCompare(
      String(a[state.sort === "created" ? "createdAt" : "updatedAt"]),
    );
  });
}
function dateLabel(value) {
  const date = new Date(value);
  if (Number.isNaN(+date)) return "Saved";
  const days = Math.floor((Date.now() - date.getTime()) / 86400000);
  if (days <= 0) return "Updated today";
  if (days === 1) return "Updated yesterday";
  return `Updated ${date.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) })}`;
}
function safeUrl(content) {
  try {
    const url = new URL(content);
    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}
function itemCard(item) {
  const card = node("article", "item-card");
  const palette = colors[item.color] || colors.blue;
  for (const [key, value] of Object.entries(palette))
    card.style.setProperty(`--item-${key}`, value);
  const main = node("button", "item-card-main");
  main.dataset.itemId = item.id;
  main.setAttribute("aria-label", `${item.kind === "note" ? "Read" : "Edit"} ${item.title}`);
  main.addEventListener("click", () => item.kind === "note" ? readerUI.open(item) : openEditor(item));
  const header = node("div", "item-card-header");
  const mark = node("span", "item-kind-icon");
  mark.innerHTML = icon(item.kind === "link" ? "link" : "note");
  header.append(mark, node("span", "item-workspace", item.workspace));
  let excerpt = item.content.trim() || "An open page. Make it yours.";
  if (item.kind === "link") {
    try {
      excerpt = new URL(item.content).hostname.replace(/^www\./, "");
    } catch {}
  }
  main.append(
    header,
    node("h3", "", item.title),
    node("p", "item-excerpt", excerpt),
  );
  const foot = node("div", "item-card-footer");
  const date = node("span", "", dateLabel(item.updatedAt));
  date.title = new Date(item.updatedAt).toLocaleString();
  const actions = node("div", "card-actions");
  if (item.archived) {
    const restore = node("button", "icon-button");
    restore.innerHTML = icon("restore");
    restore.title = "Restore item";
    restore.setAttribute("aria-label", `Restore ${item.title}`);
    restore.addEventListener(
      "click",
      run(() => updateItem(item, { archived: false }, "Item restored.")),
    );
    actions.append(restore);
  } else {
    if (item.kind === "link" && safeUrl(item.content)) {
      const link = node("a", "link-open", "Open");
      link.href = safeUrl(item.content);
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.insertAdjacentHTML("beforeend", icon("external"));
      link.setAttribute("aria-label", `Open ${item.title} in a new tab`);
      actions.append(link);
    }
    const pin = node("button", "icon-button pin-button");
    pin.innerHTML = icon("pin");
    pin.setAttribute(
      "aria-label",
      `${item.pinned ? "Unpin" : "Pin"} ${item.title}`,
    );
    pin.setAttribute("aria-pressed", String(item.pinned));
    pin.title = item.pinned ? "Unpin item" : "Pin item";
    pin.addEventListener(
      "click",
      run(() =>
        updateItem(
          item,
          { pinned: !item.pinned },
          item.pinned ? "Item unpinned." : "Pinned to the top.",
        ),
      ),
    );
    actions.append(pin);
  }
  foot.append(date, actions);
  card.append(main, foot);
  return card;
}
const desktopTools = () => getDesktopTools(firebaseMode);

function renderToolLauncher() {
  const tools=desktopTools();
  // Customizing (bottom bar + pins) lives behind one Edit button; the grid is just your tools.
  if(!$("#tools-edit")){const screen=$("#tools-screen"),head=node("div","tools-head"),b=node("button","tools-edit-toggle","Edit");b.id="tools-edit";b.type="button";b.setAttribute("aria-pressed","false");b.onclick=()=>{const on=!screen.classList.contains("editing");screen.classList.toggle("editing",on);b.textContent=on?"Done":"Edit";b.setAttribute("aria-pressed",String(on));};head.append(node("span","tools-count",""),b);screen.prepend(head);}
  $(".tools-count").textContent=`${tools.length} tools`;
  $("#tools-grid").replaceChildren(...tools.map(tool=>{const button=node("button","tool-tile");button.dataset.view=tool.view;const mark=node("span","tool-tile-icon");mark.innerHTML=icon(tool.icon);button.append(mark,node("strong","",tool.name),node("span","",tool.detail));if(tool.view!=="settings")sidebarTools?.decorateTile(button,tool);const item=node("div","tool-launcher-item");item.append(button);const pins=node("div","tool-pin-actions");if(sidebarTools&&tool.view!=="settings")pins.append(sidebarTools.pinButton(tool));if(mobileShell)pins.append(mobileShell.pinButton(tool));item.append(pins);return item}));
}
function renderSearch() {
  const result = $("#home-results");
  result.replaceChildren();
  const query = $("#home-search").value.trim().toLowerCase();
  if (!query) { result.append(node("p", "muted", "Start typing to search your tools, notes and shortcuts.")); return; }
  const tools = [{view:"compositions",name:"Compositions",keywords:"engagement purpose cross level tool composition connection"},{view:"development",name:"Development",keywords:"developer graph tool map parent children dependencies capability coverage progress missing connections proposals"},{view:"environments",name:"Environments",keywords:"work home people environment events wall membership coworkers relationships"},{view:"timeline",name:"Life Timeline",keywords:"past present future memory experiences conversation capture intentions import database"},{view:"radar",name:"Discovery Radar",keywords:"discover novelty unfamiliar subjects activities skills experiences horizons"},{view:"context",name:"Living Context",keywords:"memory understanding life priorities context review"},{view:"integration",name:"Integration",keywords:"roadmap capabilities schemas development inbox context"},{view:"foundations",name:"Foundations",keywords:"knowledge principles quotes tensions practices growth beliefs realizations"},{view:"connections",name:"Connections & system reports",keywords:"icloud apple linux cpu memory disk battery"},{view:"analytics",name:"Status & Analytics",keywords:"stats development connections"},{view:"notes",name:"Notes"},{view:"shortcuts",name:"Shortcuts"},{view:"pinned",name:"Pinned"},{view:"settings",name:"Settings"},...(firebaseMode ? [{view:"reminders",name:"Reminders"},{view:"calendar",name:"Calendar"},{view:"contacts",name:"Contacts"},{view:"harvest",name:"Harvest"}] : [])];
  const matches = tools.filter(tool => `${tool.name} ${tool.keywords??""}`.toLowerCase().includes(query));
  for (const tool of matches) { const button = node("button", "home-tool-result", tool.name); button.dataset.view = tool.view; result.append(button); }
  const items = state.items.filter(item => !item.archived && `${item.title} ${item.content} ${item.workspace}`.toLowerCase().includes(query)).slice(0,30);
  if (items.length) { const grid = node("div", "item-grid"); grid.append(...items.map(itemCard)); result.append(grid); }
  if (!matches.length && !items.length) result.append(node("p", "muted", "No matching tools or saved items."));
}
$("#home-search").addEventListener("input", renderSearch);
function render() {
  readerUI?.refresh();
  const homeView = state.view === "home";
  const searchView = state.view === "search";
  const codexView = state.view === "codex";
  const antigravityView = state.view === "antigravity";
  const claudeView = state.view === "claude" || antigravityView || codexView;
  const toolsView = state.view === "tools";
  $("#tools-screen").hidden = !toolsView;
  $("#planner-switch").hidden = !["reminders","calendar"].includes(state.view);
  if(toolsView)renderToolLauncher();
  const settingsView = state.view === "settings";
  aiSettingsUI?.setView(state.view);
  const analyticsView = state.view === "analytics";
  const connectionsView = state.view === "connections";
  const radarView = state.view === "radar";
  $("#radar-screen").hidden=!radarView;radarUI?.setActive(radarView);
  const photosView=state.view==="photos";photosUI?.setView(state.view);
  const musicView=state.view==="music";musicUI?.setView(state.view);
  const cognitiveView=state.view==="cognitive";cognitiveUI?.setView(state.view);
  const financeView=state.view==="finance";onepayUI?.setView(state.view);
  const heartbeatView=state.view==="heartbeat";heartbeatUI?.setView(state.view);
  const compositionView=state.view==="compositions";compositionUI?.setView(state.view);
  const developmentView=state.view==="development";developmentUI?.setView(state.view);
  const environmentsView=state.view==="environments";environmentsUI?.setView(state.view);
  const timelineView = state.view === "timeline";timelineUI?.setView(state.view);
  const contextView = state.view === "context";
  contextUI?.setView(state.view);
  const integrationView = state.view === "integration";
  integrationUI?.setView(state.view);
  const foundationsView = state.view === "foundations";
  foundationsUI?.setView(state.view);
  $("#connections-screen").hidden = !connectionsView;
  connectionsUI?.setView(state.view);
  $("#analytics-screen").hidden = !analyticsView;
  const organizerView = ["reminders","calendar"].includes(state.view);
  organizerUI?.setView(state.view);
  $("#home-screen").hidden = !homeView;
  $("#search-screen").hidden = !searchView;
  $("#claude-screen").hidden = !claudeView; $("#codex-screen").hidden = true; // Codex lives in the shared chat screen
  claudeUI?.setView(state.view);
  $("#settings-screen").hidden = !settingsView;
  $(".page-heading").hidden = homeView || searchView || claudeView || analyticsView || connectionsView || foundationsView || integrationView || contextView || timelineView || developmentView || environmentsView || radarView || compositionView || heartbeatView || financeView || cognitiveView || photosView || musicView;
  $("#desktop").classList.toggle("on-home", homeView);
  if (homeView) homeUI?.render();
  if (searchView) renderSearch();
  const peopleView = ["contacts", "harvest"].includes(state.view);
  peopleUI?.setView(state.view);
  $(".library").hidden = peopleView || homeView || searchView || claudeView || settingsView || analyticsView || connectionsView || foundationsView || integrationView || contextView || timelineView || developmentView || environmentsView || radarView || compositionView || heartbeatView || financeView || cognitiveView || photosView || musicView || organizerView || toolsView;
  renderNav();
  renderWorkspaces();
  mobileShell?.render(state.view,["all","pinned","trash",...workspaces.map(space=>space.name)]);
  const mobileActions = {foundations:"New foundation",notes:"New note",shortcuts:"New shortcut",reminders:"New reminder",calendar:"New event",contacts:"New contact"};
  $("#mobile-create").hidden = !mobileActions[state.view];
  $("#mobile-create").setAttribute("aria-label",mobileActions[state.view]??"Create new");
  const titles = {
    notes: "Notes",
    shortcuts: "Shortcuts",
    reminders: "Reminders",
    calendar: "Calendar",
    settings: "Settings",
    analytics: "Status & Analytics",
    tools: "Tools",
    contacts: "Your contacts.",
    harvest: "Harvest.",
    all: "Your desktop.",
    pinned: "The important things.",
    trash: "A little breathing room.",
  };
  const descriptions = {
    notes: "Your saved thoughts and linked plans.",
    shortcuts: "Websites you want to keep close.",
    reminders: "Follow-ups, due dates, and what comes next.",
    calendar: "Make time for your plans.",
    settings: "Connections, backups, and your account.",
    tools: "Everything in one place.",
    contacts: "Bring your people into one place, then open Harvest to reflect on your connections.",
    harvest: "People & Connection · Cultivate the conditions. Harvest the experience.",
    all: "A home for your ideas, plans, and everyday essentials.",
    pinned: "Your pinned notes and shortcuts, all within reach.",
    trash: "Your items are kept here until you restore them.",
  };
  const labels = {antigravity:"Antigravity",codex:"Codex",claude:"Claude & Terminal", search:"Search", photos:"Photos", music:"Music", cognitive:"Cognitive Operations", finance:"Finances", heartbeat:"Intelligence Heartbeat", compositions:"Compositions", development:"Development", environments:"Environments", timeline:"Life Timeline", radar:"Discovery Radar", context:"Living Context", integration:"Integration", foundations:"Foundations", connections:"Connections", analytics:"Analytics", home: "Home", settings: "Settings", tools:"Tools", contacts:"Contacts", harvest:"Harvest", notes:"Notes",shortcuts:"Shortcuts",reminders:"Reminders",calendar:"Calendar", all: "Notes & shortcuts", pinned: "Pinned", trash: "Trash" };
  $("#page-title").textContent = titles[state.view] || `${state.view}.`;
  $("#page-description").textContent =
    descriptions[state.view] ||
    workspaces.find((x) => x.name === state.view)?.detail ||
    "";
  $("#breadcrumb-current").textContent = labels[state.view] || state.view;
  $("#page-kicker").textContent =
    state.view === "all"
      ? "A LITTLE MORE ORGANIZED"
      : state.view === "trash"
        ? "NOT GONE. JUST SET ASIDE."
        : "YOUR SPACE, YOUR WAY";
  $("#new-item").hidden = state.view === "trash" || peopleView || homeView || searchView || claudeView || settingsView || analyticsView || connectionsView || foundationsView || integrationView || contextView || timelineView || developmentView || environmentsView || radarView || compositionView || heartbeatView || financeView || cognitiveView || photosView || musicView || organizerView || toolsView;
  $(".tabs").hidden = ["notes","shortcuts"].includes(state.view);
  $("#new-item").textContent = state.view === "shortcuts" ? "New shortcut" : "New note";
  $$("[data-kind]").forEach((button) => {
    const active = button.dataset.kind === state.kind;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
  });
  const items = filteredItems();
  $("#filtered-count").textContent = items.length;
  $("#result-summary").textContent =
    `${items.length} ${items.length === 1 ? "item" : "items"}${state.search.trim() ? ` matching “${state.search.trim()}”` : state.view === "trash" ? " in trash" : " in this space"}`;
  const grid = $("#item-grid");
  grid.replaceChildren(...items.map(itemCard));
  const empty = !items.length;
  $("#empty-state").hidden = !empty;
  const filtered = !!state.search || state.kind !== "all";
  $("#empty-title").textContent = filtered
    ? "Nothing here matches."
    : state.view === "trash"
      ? "Nothing in the trash."
      : state.view === "pinned"
        ? "Keep your favorites close."
        : "Start with one good note.";
  $("#empty-description").textContent = filtered
    ? "Try a different search or switch to Everything."
    : state.view === "trash"
      ? "Items you move to trash will stay here, ready to restore."
      : state.view === "pinned"
        ? "Use the pin on any item to keep it at the top of your desktop."
        : "A plan for later, a thought worth keeping, or a link you use every day.";
  $(".empty-actions").hidden =
    filtered || ["trash", "pinned"].includes(state.view);
}
function draft() {
  return {
    title: $("#item-title").value.trim(),
    content: $("#item-content").value,
    workspace: $("#item-workspace").value,
    color: $("#item-color").value,
    pinned: $("#item-pinned").checked,
    kind: state.editorKind,
  };
}
function setEditorKind(kind) {
  state.editorKind = kind;
  $$("[data-editor-kind]").forEach((button) =>
    button.classList.toggle("selected", button.dataset.editorKind === kind),
  );
  $("#editor-kicker").textContent = kind === "link" ? "SHORTCUTS" : "NOTES";
  $("#note-options summary").textContent = kind === "link" ? "Shortcut options" : "Note options";
  $("#editor-heading").textContent =
    `${state.editing ? "Edit" : "New"} ${kind === "link" ? "shortcut" : "note"}`;
  $("#content-label").textContent =
    kind === "link" ? "Website address" : "Your note";
  $("#item-content").placeholder =
    kind === "link" ? "https://example.com" : "Start anywhere…";
  $("#item-content").rows = kind === "link" ? 3 : 12;
  $("#item-content").required = kind === "link";
  $("#content-help").textContent =
    kind === "link"
      ? "Use a full https:// or http:// address. Links open in a new tab."
      : "Plain text, with room to think. Changes save when you select Save.";
  $("#save-item").textContent = state.editing?.archived
    ? "Save changes"
    : `Save ${kind === "link" ? "shortcut" : "note"}`;
}
function openEditor(item = null, kind = "note", returnToReader = false) {
  editorReturnId = returnToReader ? item?.id : null;
  $("#note-options").open = false;
  $("#type-picker").hidden = Boolean(item);
  state.editing = item;
  $("#item-title").value = item?.title || "";
  $("#item-content").value = item?.content || "";
  $("#item-workspace").value =
    item?.workspace ||
    (workspaces.some((space) => space.name === state.view)
      ? state.view
      : "Personal");
  $("#item-color").value = item?.color || "teal";
  $("#item-pinned").checked = item?.pinned || false;
  $("#editor-error").textContent = "";
  $("#revision-panel").hidden = true;
  $("#revision-list").replaceChildren();
  $("#archive-item").hidden = !item;
  $("#archive-item").textContent = item?.archived
    ? "Restore item"
    : "Move to trash";
  $("#show-history").hidden = !item;
  setEditorKind(item?.kind || kind);
  state.baseline = JSON.stringify(draft());
  $("#note-related").replaceChildren();
  $("#editor").showModal();
  if(item?.kind === "note")organizerUI?.relatedNote(item.id,$("#note-related"));
  $("#item-title").focus();
}
function confirmAction(
  title,
  description,
  yes = "Discard changes",
  no = "Keep editing",
) {
  const dialog = $("#confirm-dialog");
  $("#confirm-title").textContent = title;
  $("#confirm-description").textContent = description;
  $("#confirm-yes").textContent = yes;
  $("#confirm-no").textContent = no;
  return new Promise((resolve) => {
    let answer = false;
    const accept = () => {
      answer = true;
      dialog.close();
    };
    const decline = () => dialog.close();
    const done = () => {
      $("#confirm-yes").removeEventListener("click", accept);
      $("#confirm-no").removeEventListener("click", decline);
      resolve(answer);
    };
    $("#confirm-yes").addEventListener("click", accept);
    $("#confirm-no").addEventListener("click", decline);
    dialog.addEventListener("close", done, { once: true });
    dialog.showModal();
    $("#confirm-no").focus();
  });
}
async function closeEditor() {
  if (savingItem) return;
  if (
    JSON.stringify(draft()) !== state.baseline &&
    !(await confirmAction(
      "Discard changes?",
      "Your unsaved changes will be lost.",
    ))
  )
    return;
  $("#editor").close();
  returnToNote();
}
function returnToNote(fallback = null) {
  const id = editorReturnId;
  editorReturnId = null;
  const item = state.items.find(item=>item.id === id) ?? fallback;
  if (item?.kind === "note") readerUI.open(item);
}
async function updateItem(item, patch, message) {
  try {
    const {item:saved} = await api(`/api/items/${encodeURIComponent(item.id)}`, {
      method: "PUT",
      body: JSON.stringify({ ...item, ...patch }),
    });
    state.items = state.items.filter(i=>i.id !== saved.id).concat(saved);
    render();
    if (message) toast(message);
    return saved;
  } catch (error) {
    if (error.status === 409) await reload();
    throw error;
  }
}
async function exportBackup() {
  const backup = await api("/api/export");
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" }),
  );
  const anchor = node("a");
  anchor.href = url;
  anchor.download = `bossmans-desktop-${new Date().toISOString().slice(0, 10)}.json`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  toast("Backup downloaded. Keep it somewhere safe.");
}
function openImport() {
  state.pendingImport = null;
  $("#import-file").value = "";
  $("#import-preview").hidden = true;
  $("#import-preview").replaceChildren();
  $("#import-error").textContent = "";
  $("#confirm-import").disabled = true;
  $("#import-dialog").showModal();
}
async function boot() {
  hydrateIcons();
  $("#import-limit").textContent = firebaseMode ? "250" : "1,000";
  try {
    const auth = await api("/api/auth");
    state.configured = auth.configured;
    if (auth.authenticated) await openDesktop();
    else showAuth(auth.configured);
  } catch (error) {
    // Say why, and try again on our own (2s, 4s, 8s … up to 30s), with a button to retry now.
    bootDelay = Math.min(30, bootDelay ? bootDelay * 2 : 2);
    const loading = $("#loading");
    loading.replaceChildren();
    const msg = document.createElement("p");
    msg.textContent = `${isConnectionProblem(error) ? reasonFor(error) : "Couldn’t open your desktop: " + error.message} · retrying in ${bootDelay}s`;
    const again = document.createElement("button"); again.className = "button secondary"; again.type = "button"; again.textContent = "Retry now";
    again.onclick = () => { clearTimeout(bootTimer); loading.innerHTML = '<span class="splash-mark" aria-hidden="true">▦</span><span class="splash-text">Opening your desktop…</span>'; boot(); };
    loading.append(msg, again);
    clearTimeout(bootTimer); bootTimer = setTimeout(() => { loading.innerHTML = '<span class="splash-mark" aria-hidden="true">▦</span><span class="splash-text">Opening your desktop…</span>'; boot(); }, bootDelay * 1000);
  }
}
let bootDelay = 0, bootTimer = null;

$("#auth-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("#auth-error").textContent = "";
  if (
    !state.configured &&
    $("#password").value !== $("#confirm-password").value
  ) {
    $("#auth-error").textContent = "The passwords don’t match.";
    return;
  }
  try {
    await busy($("#auth-submit"), async () => {
      await api(state.configured ? "/api/login" : "/api/setup", {
        method: "POST",
        body: JSON.stringify({
          email: $("#email").value.trim(),
          password: $("#password").value,
        }),
      });
      state.configured = true;
      await openDesktop();
    });
  } catch (error) {
    $("#auth-error").textContent = error.message;
  }
});
$("#google-sign-in").addEventListener("click", async () => {
  if (!firebaseMode) return;
  $("#auth-error").textContent = "";
  try {
    await busy($("#google-sign-in"), async () => {
      await firebaseClient.signInWithGoogle();
      state.configured = true;
      await openDesktop();
    });
  } catch (error) {
    $("#auth-error").textContent = error.message;
  }
});
$("#auth-toggle").addEventListener("click", () => showAuth(!state.configured));
$("#reset-password").addEventListener("click", async () => {
  $("#auth-error").textContent = "";
  const email = $("#email").value.trim();
  if (!email || !$("#email").checkValidity()) {
    $("#auth-error").textContent = "Enter your email address first.";
    $("#email").focus();
    return;
  }
  try {
    await busy($("#reset-password"), () =>
      api("/api/reset", { method: "POST", body: JSON.stringify({ email }) }),
    );
    toast(
      "If an account exists for that email, a password reset link is on its way.",
    );
  } catch (error) {
    $("#auth-error").textContent = error.message;
  }
});
$("#logout").addEventListener(
  "click",
  run(async () => {
    await uxTracker?.stop(); uxTracker = null;
    await api("/api/logout", { method: "POST", body: "{}" });
    stopRealtime?.();
    stopRealtime = null;
    state.items = [];
    showAuth(true);
    $("#password").focus();
  }),
);
document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-view]");
  if (button) changeView(button.dataset.view);
});
$$("[data-kind]").forEach((button) =>
  button.addEventListener("click", () => {
    state.kind = button.dataset.kind;
    render();
    button.focus();
  }),
);
$(".tabs").addEventListener("keydown", (event) => {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const tabs = $$("[data-kind]");
  let index = tabs.indexOf(document.activeElement);
  index =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? tabs.length - 1
        : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) %
          tabs.length;
  tabs[index].click();
});
$("#search").addEventListener("input", (event) => {
  state.search = event.target.value;
  render();
});
$("#sort").addEventListener("change", (event) => {
  state.sort = event.target.value;
  render();
});
$("#new-item").addEventListener("click", () => openEditor(null,state.view === "shortcuts" ? "link" : "note"));
$("#empty-note").addEventListener("click", () => openEditor());
$("#empty-link").addEventListener("click", () => openEditor(null, "link"));
$("#editor-close").addEventListener("click", run(closeEditor));
$("#cancel-edit").addEventListener("click", run(closeEditor));
$("#editor").addEventListener("cancel", (event) => {
  event.preventDefault();
  run(closeEditor)();
});
$$("[data-editor-kind]").forEach((button) =>
  button.addEventListener("click", () =>
    setEditorKind(button.dataset.editorKind),
  ),
);
$("#editor-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (savingItem) return;
  $("#editor-error").textContent = "";
  const data = draft();
  if (!data.title) {
    $("#editor-error").textContent = "Add a title so you can find this again.";
    return;
  }
  if (data.kind === "link" && !safeUrl(data.content.trim())) {
    $("#editor-error").textContent =
      "Enter a valid http:// or https:// address.";
    return;
  }
  if (data.kind === "link") data.content = data.content.trim();
  savingItem = true;
  $("#editor-form").inert = true;
  $("#content-help").textContent = "Saving…";
  try {
    await busy($("#save-item"), async () => {
      const existing = state.editing;
      const {item:saved} = await api(
        existing
          ? `/api/items/${encodeURIComponent(existing.id)}`
          : "/api/items",
        {
          method: existing ? "PUT" : "POST",
          body: JSON.stringify(
            existing
              ? {
                  ...data,
                  version: existing.version,
                  archived: existing.archived,
                }
              : data,
          ),
        },
      );
      state.items = state.items.filter(i=>i.id !== saved.id).concat(saved);
      $("#editor").close();
      render();
      returnToNote(saved);
      toast(
        existing
          ? "Changes saved."
          : `${data.kind === "link" ? "Shortcut" : "Note"} saved. Make yourself at home.`,
      );
    });
  } catch (error) {
    $("#editor-error").textContent =
      error.status === 409
        ? "This item changed elsewhere. Your draft is still here. Copy any changes, then close and reopen the item to see the latest version."
        : error.message;
    if (error.status === 409) await reload().catch(() => {});
  } finally {
    savingItem = false;
    $("#editor-form").inert = false;
    if ($("#editor").open) updateDraftStatus();
  }
});
$("#archive-item").addEventListener("click", async () => {
  const item = state.editing;
  if (!item || savingItem) return;
  if (
    JSON.stringify(draft()) !== state.baseline &&
    !(await confirmAction(
      "Discard this draft?",
      `Your unsaved changes will be discarded before ${item.archived ? "restoring" : "moving"} this item.`,
      "Continue",
      "Keep editing",
    ))
  )
    return;
  savingItem = true;
  $("#editor-form").inert = true;
  try {
    await busy($("#archive-item"), () =>
      updateItem(
        item,
        { archived: !item.archived },
        item.archived
          ? "Item restored."
          : "Moved to trash. You can restore it anytime.",
      ),
    );
    $("#editor").close();
    returnToNote();
  } catch (error) {
    $("#editor-error").textContent = error.message;
  } finally {
    savingItem = false;
    $("#editor-form").inert = false;
  }
});
$("#show-history").addEventListener("click", async () => {
  if (!$("#revision-panel").hidden) {
    $("#revision-panel").hidden = true;
    return;
  }
  try {
    await busy($("#show-history"), async () => {
      const { revisions } = await api(
        `/api/items/${encodeURIComponent(state.editing.id)}/history`,
      );
      const list = $("#revision-list");
      list.replaceChildren();
      if (!revisions.length)
        list.append(node("p", "muted", "No earlier versions yet."));
      revisions
        .slice()
        .sort((a, b) => b.version - a.version)
        .forEach((revision) => {
          const row = node("div", "revision-row");
          row.append(
            node(
              "span",
              "",
              `Version ${revision.version} · ${new Date(revision.updatedAt).toLocaleString()}`,
            ),
          );
          const button = node("button", "", "Load this version");
          button.type = "button";
          button.addEventListener("click", () => {
            $("#item-title").value = revision.title;
            $("#item-content").value = revision.content;
            $("#item-workspace").value = revision.workspace;
            $("#item-color").value = revision.color;
            $("#item-pinned").checked = revision.pinned;
            setEditorKind(revision.kind);
            updateDraftStatus();
            $("#revision-panel").hidden = true;
            toast("Previous version loaded. Review it, then save to restore.");
          });
          row.append(button);
          list.append(row);
        });
      $("#revision-panel").hidden = false;
    });
  } catch (error) {
    $("#editor-error").textContent = error.message;
  }
});
["#sidebar-export", "#footer-export"].forEach((selector) =>
  $(selector).addEventListener("click", run(exportBackup)),
);
$("#import-button").addEventListener("click", openImport);
["#import-close", "#import-cancel"].forEach((selector) =>
  $(selector).addEventListener("click", () => $("#import-dialog").close()),
);
$("#import-file").addEventListener("change", async (event) => {
  state.pendingImport = null;
  $("#confirm-import").disabled = true;
  $("#import-error").textContent = "";
  $("#import-preview").hidden = true;
  try {
    const file = event.target.files[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024)
      throw new Error("Choose a backup smaller than 5 MB.");
    const data = JSON.parse(await file.text());
    const items = Array.isArray(data) ? data : data.items;
    const limit = firebaseMode ? 250 : 1000;
    if (!Array.isArray(items) || !items.length || items.length > limit)
      throw new Error(
        `Choose a JSON backup containing between 1 and ${limit.toLocaleString()} items.`,
      );
    if (
      items.some(
        (item) =>
          !item ||
          typeof item.title !== "string" ||
          typeof item.content !== "string" ||
          !["note", "link"].includes(item.kind),
      )
    )
      throw new Error(
        "Some items are missing a title, content, or valid item type.",
      );
    state.pendingImport = items;
    const preview = $("#import-preview");
    preview.replaceChildren();
    const existing = new Set(state.items.map((x) => x.id));
    const duplicateCount = items.filter((x) => existing.has(x.id)).length;
    preview.append(
      node(
        "p",
        "",
        `${items.length} items found${duplicateCount ? ` · ${duplicateCount} already on this desktop` : ""}.`,
      ),
    );
    const list = node("ul");
    items
      .slice(0, 8)
      .forEach((item) => list.append(node("li", "", item.title)));
    if (items.length > 8)
      list.append(node("li", "", `And ${items.length - 8} more…`));
    preview.append(list);
    preview.hidden = false;
    $("#confirm-import").disabled = false;
  } catch (error) {
    $("#import-error").textContent =
      error instanceof SyntaxError
        ? "This file isn’t valid JSON. Choose a Desktop backup."
        : error.message;
  }
});
$("#confirm-import").addEventListener("click", async () => {
  if (!state.pendingImport) return;
  try {
    await busy($("#confirm-import"), async () => {
      const { imported, skipped } = await api("/api/import", {
        method: "POST",
        body: JSON.stringify({ items: state.pendingImport }),
      });
      $("#import-dialog").close();
      await reload();
      toast(
        `${imported} ${imported === 1 ? "item" : "items"} imported${skipped ? `; ${skipped} existing items skipped` : ""}.`,
      );
    });
  } catch (error) {
    $("#import-error").textContent = error.message;
  }
});
const mobileLayout = window.matchMedia("(max-width: 650px)");
function setMenu(open) {
  $("#sidebar").classList.toggle("open", open);
  $("#menu-toggle").setAttribute("aria-expanded", String(open));
  $("#sidebar").inert = mobileLayout.matches && !open;
  if(mobileLayout.matches && !open)$("#sidebar").setAttribute("aria-hidden","true");else $("#sidebar").removeAttribute("aria-hidden");
  $("#menu-backdrop").hidden = !mobileLayout.matches || !open;
}
$("#menu-backdrop").addEventListener("click", () => setMenu(false));
mobileLayout.addEventListener("change", () => setMenu(false));
setMenu(false);
$("#menu-toggle").addEventListener("click", () =>
  setMenu(!$("#sidebar").classList.contains("open")),
);
document.addEventListener("click", (event) => {
  if (
    $("#sidebar").classList.contains("open") &&
    !event.target.closest("#sidebar,#menu-toggle")
  )
    setMenu(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && $("#sidebar").classList.contains("open")) {
    setMenu(false);
    $("#menu-toggle").focus();
    return;
  }
  const typing = event.target.closest(
    'input,textarea,select,[contenteditable="true"]',
  );
  if (
    typing ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    $("dialog[open]") ||
    $("#desktop").hidden
  )
    return;
  if (event.key === "/") {
    event.preventDefault();
    if (["home", "search"].includes(state.view)) { if (state.view !== "search") changeView("search"); $("#home-search").focus(); }
    else $("#search").focus();
  }
  if (event.key.toLowerCase() === "n") {
    event.preventDefault();
    openEditor();
  }
});
window.addEventListener("beforeunload", (event) => {
  if ($("#editor").open && JSON.stringify(draft()) !== state.baseline) {
    event.preventDefault();
    event.returnValue = "";
  }
});
$("#mobile-create").addEventListener("click",()=>{
  if(state.view === "foundations")foundationsUI?.create();
  else if(["notes","shortcuts"].includes(state.view))$("#new-item").click();
  else if(["reminders","calendar"].includes(state.view))organizerUI?.create();
  else if(state.view === "contacts")peopleUI?.createContact();
});
aiSettingsUI = mountAISettings({api,toast});
sidebarTools = mountSidebarTools({getTools:()=>desktopTools().filter(tool=>tool.view!=="settings"),navigate:changeView,icon,toast,onChange:()=>renderNav()});
const radarRecords=document.createElement("section");$("#radar-screen").append(radarRecords);
radarUI=mountIntelligence({root:$("#radar-screen"),recordsPanel:radarRecords,api,toast,onRecords:()=>{},radar:true});
photosUI=mountPhotos({api,toast});musicUI=mountMusic({api,toast});
cognitiveUI=mountCognitiveOperations({api,toast,navigate:changeView});
onepayUI=mountOnePay({api,toast});
heartbeatUI=mountHeartbeat({api,toast,navigate:changeView,getView:()=>state.view,canTrack:()=>!$("#desktop").hidden});
compositionUI=mountCompositions({api,navigate:changeView,toast,openSource:row=>{if(row.module==='livingContext'){changeView('timeline');timelineUI?.openRecord(row.record.id);}else if(row.module==='contacts'||row.module==='harvest'){changeView('contacts');peopleUI?.selectContact(row.record.id);}else changeView(({insight:'radar',uiRegistry:'integration',system:'connections'})[row.module]??row.module);}});
developmentUI=mountDevelopment({api,navigate:changeView,toast,openComposition:id=>{compositionUI.select(id);changeView('compositions');}});
environmentsUI=mountEnvironments({api,toast,navigate:changeView,getNotes:()=>state.items,openContext:id=>{changeView("timeline");timelineUI?.openRecord(id);},openNote:id=>{const note=state.items.find(r=>r.id===id);if(note)readerUI.open(note);else toast("Note unavailable.");},openContact:id=>{changeView("contacts");peopleUI?.selectContact(id);}});
timelineUI=mountContext({api,toast,navigate:changeView,timeline:true});
contextUI = mountContext({api,toast,navigate:changeView});
integrationUI = mountIntegration({api,navigate:changeView});
foundationsUI = mountFoundations({api,toast,navigate:changeView,getNotes:()=>state.items,
 openNote:id=>{const note=state.items.find(r=>r.id===id);if(note)readerUI.open(note);else toast("This note is unavailable.");},
 openContact:id=>{changeView("contacts");peopleUI?.selectContact(id);}
});
connectionsUI = mountConnections({api,toast,navigate:changeView});
claudeUI = mountClaudeTerminal({toast});
// Phones: tool-page descriptions are folded to a line; tapping one reads the rest.
document.addEventListener("click",(e)=>{if(!matchMedia("(max-width: 650px)").matches||e.target.closest("a,button,input,select,textarea,label"))return;const p=e.target.closest(".dev-header > p:not(.eyebrow), .composition-header > p:not(.eyebrow), .analytics-heading p.muted, .search-heading p.muted, .dev-panel > p");if(p)p.classList.toggle("is-open");});
homeUI = mountHome({api,firebaseMode,icon,navigate:changeView,getItems:()=>state.items,getTools:desktopTools,openEditor:(item,kind)=>openEditor(item,kind),openItem:item=>item.kind==="note"?readerUI.open(item):openEditor(item)});
readerUI = mountNoteReader({
  getItems:()=>state.items, toast, update:updateItem,
  edit:item=>openEditor(item,"note",true),
  related:(id,target)=>organizerUI?.relatedNote(id,target,{dialog:$("#note-reader"),beforeNavigate:()=>readerUI.close()}),
});
function updateDraftStatus() {
  $("#content-help").textContent = JSON.stringify(draft()) !== state.baseline
    ? "Unsaved changes · Select Save to keep them."
    : "Changes save when you select Save.";
}
$("#editor-form").addEventListener("input",updateDraftStatus);
$("#editor-form").addEventListener("change",updateDraftStatus);
mountAppearance();
mobileShell = mountMobileShell({getTools:desktopTools,icon,toast});
netStatus = mountNetStatus({ onRetry: async () => { await reload(); changeView(state.view); } });
// Opened from a notification (the service worker adds ?nfy=<type>): drop it from the address and record whether you act.
{const n=takeNotifyParam(location.href);if(n.type){history.replaceState(history.state,"",n.href);armAct(n.type);}}
// Notification tapped while the app is already open: go where it points (chat links are handled by the chat dock).
navigator.serviceWorker?.addEventListener("message",e=>{if(e.data?.type!=="open-url")return;try{const u=new URL(e.data.url);if(u.origin===location.origin&&!u.searchParams.has("chat"))location.href=u.href;}catch{}});
const requestedView = new URL(location.href).searchParams.get("view");
let rememberedView=null;try{rememberedView=localStorage.getItem("desktop.lastView");}catch{}
// The installed app launches at "?view=home"; that's just the default, so it shouldn't override where you were.
// A link to any other screen still wins.
if(knownViews.has(requestedView)&&requestedView!=="home")state.view=requestedView;
else if(knownViews.has(rememberedView))state.view=rememberedView;
if(state.view!==(requestedView??"home")){try{const u=new URL(location.href);u.searchParams.set("view",state.view);history.replaceState({desktopView:state.view},"",u);}catch{}}
// Keep the scroll position too, so a refresh or an automatic update lands exactly where you were.
addEventListener("pagehide",()=>{try{localStorage.setItem("desktop.lastScroll",JSON.stringify({view:state.view,top:$("#main-content").scrollTop}));}catch{}});
await boot();
try{const saved=JSON.parse(localStorage.getItem("desktop.lastScroll")||"null");if(saved&&saved.view===state.view&&saved.top>0)setTimeout(()=>{$("#main-content").scrollTop=saved.top;},400);}catch{}

async function checkChatGPTConnection() {
  const response = await fetch("/api/chatgpt-link", { cache: "no-store" });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not check ChatGPT connection.");
  $("#chatgpt-link-status").textContent = result.message;
  $("#settings-connection-preview").dataset.status = result.ready ? "ready" : result.linked ? "attention" : "inactive";
  $("#settings-connection-preview").textContent = result.ready ? "Connected" : result.linked ? "Needs attention" : "Not linked";
  $("#chatgpt-link").textContent = result.linked ? "Relink account" : "Link account";
  $("#chatgpt-unlink").hidden = !result.linked;
}
$("#settings-local-message").hidden = firebaseMode;
$("#settings-contacts").hidden = !firebaseMode;
if (firebaseMode) {
  $("#chatgpt-connection").hidden = false;
  $("#chatgpt-check").addEventListener("click", async () => {
    try { await busy($("#chatgpt-check"), checkChatGPTConnection); }
    catch (error) { $("#chatgpt-link-status").textContent = error.message; }
  });
  checkChatGPTConnection().catch(() => { $("#settings-connection-preview").textContent = "Check connection"; $("#chatgpt-link-status").textContent = "Use Check ChatGPT connection to verify your account link."; });
  $("#chatgpt-link").addEventListener("click", async () => {
    try {
      await busy($("#chatgpt-link"), () => firebaseClient.linkChatGPTAccount());
      await checkChatGPTConnection();
    } catch (error) { $("#chatgpt-link-status").textContent = error.message; }
  });
  $("#chatgpt-unlink").addEventListener("click", async () => {
    try {
      const response = await fetch("/api/chatgpt-link", { method: "DELETE" });
      if (!response.ok) throw new Error("Could not disconnect. Try again.");
      $("#chatgpt-link-status").textContent = "Disconnected. ChatGPT no longer has access to your Firebase desktop.";
    } catch (error) { $("#chatgpt-link-status").textContent = error.message; }
  });
}

if (firebaseMode) {
  $("#sidebar-contacts").hidden = false;
  peopleUI = mountPeople({ api, toast });
}

if (firebaseMode) {
  $("#sidebar-plan").hidden = false;
  organizerUI = mountOrganizer({ api, toast, getNotes:()=>state.items, navigate:changeView,
    openNote:id=>{const note=state.items.find(i=>i.id===id);if(note)readerUI.open(note);else toast("This note is unavailable.");},
    openContact:id=>{changeView("contacts");peopleUI?.selectContact(id);}
  });
}

if(!$("#desktop").hidden)render();

const capabilities = [
 ["Foundations", "Built", "Private knowledge archive, source caveats, personal review, revisions, and shared ChatGPT tools."],
 ["Notes & shortcuts", "Built", "Read, edit, search, pin, Trash, and version history."],
 ["Contacts & Harvest", "Built", "Saved contacts, imports, qualities, and reflections."],
 ["Reminders & calendar", "Built", "Firebase planner with links to notes and contacts."],
 ["ChatGPT tools", "Built · connection checked separately", "Account linking is required before tools can use your Firebase data."],
 ["Mobile & appearance", "Built", "Reading view, simplified navigation, themes, text sizing, and Home Screen support."],
 ["Apple / iCloud website access", "Partial · authorization required", "Calendar & Contacts support automatic refresh and direct iCloud editing. Notes and Reminders still need an iPhone bridge."],
 ["Linux system telemetry", "Built · check live report health", "Authenticated background reporter, CPU, RAM, disk, uptime, battery and recent samples. Live status requires a fresh device report."],
 ["Background notifications", "Built · laptop push", "Reminders, chat replies, check-ins, shift alerts and nudges arrive as Web Push from the laptop. Opens, swipes and ignores per type are on the Usage tab."],
 ["Usage analytics", "Built · Usage tab", "Day and week digest of taps, screen time, errors, rage and dead taps, chat speed, kit opens and notification engagement, from the laptop's usage log. Untracked interactions are listed there too."],
];
for (const [name,status,description] of capabilities) {
 const row=node("div","capability-row");row.append(node("strong","",name),node("span","source-chip",status),node("p","muted",description));$("#implementation-tracker").append(row);
}
$("#refresh-stats").addEventListener("click",async()=>{
 await busy($("#refresh-stats"),async()=>{
  const requestEpoch = ++statsEpoch;
  $("#stats-message").textContent="Checking account data…";$("#stats-data").replaceChildren();$("#analytics-connections").replaceChildren();
  const requests=await Promise.allSettled([api("/api/items"),...(firebaseMode?[api("/api/organizer"),api("/api/contacts"),checkChatGPTConnection()]:[])]);
  if(requestEpoch !== statsEpoch || $("#desktop").hidden)return;
  const health=await Promise.allSettled([api("/api/system-report"),api("/api/icloud")]);
  if(requestEpoch !== statsEpoch || $("#desktop").hidden)return;
  health.forEach((result,i)=>{
    let label=i===0?"Linux reports: ":"iCloud Calendar & Contacts: ";
    if(result.status!=="fulfilled")label+="Could not verify";
    else if(i===0){const latest=result.value.latest;label+=latest?(Date.now()-Date.parse(latest.receivedAt)<90000?"Live":"Stale")+" · "+new Date(latest.receivedAt).toLocaleString():"Waiting for first report";}
    else label+=result.value.connected?"Authorized · Editing enabled · Last verified "+new Date(result.value.verifiedAt).toLocaleString():"Not authorized";
    $("#analytics-connections").append(node("p","",label));
  });
  const labels=["Notes & shortcuts","Planner","Contacts","ChatGPT connection"];
  const failures=[];
  function metric(label,value,total){const row=node("div","stat-row");row.append(node("span","",label),node("strong","",String(value)));if(total){const bar=node("progress");bar.max=total;bar.value=value;bar.setAttribute("aria-label",label);row.append(bar);}$("#stats-data").append(row);}
  requests.forEach((r,i)=>{if(r.status==="rejected"){failures.push(labels[i]);$("#analytics-connections").append(node("p","",labels[i]+": Could not verify. Try Refresh."));return;}const v=r.value;
   if(i===0){const active=v.items.filter(x=>!x.archived);metric("Notes",active.filter(x=>x.kind==="note").length);metric("Shortcuts",active.filter(x=>x.kind==="link").length);metric("Pinned items",active.filter(x=>x.pinned).length);metric("In Trash",v.items.filter(x=>x.archived).length);}
   if(i===1){const reminders=v.reminders.filter(x=>!x.archived),done=reminders.filter(x=>x.completed).length;metric("Completed reminders",done,reminders.length);metric("Open reminders",reminders.length-done);metric("Active calendar events",v.events.filter(x=>!x.archived).length);}
   if(i===2)metric("Saved contacts",v.contacts.length);
   if(i===3){const status=node("p","", "ChatGPT: "+$("#settings-connection-preview").textContent);$("#analytics-connections").append(status);}
  });
  $("#stats-message").textContent=(failures.length?"Partial check — "+failures.join(", ")+" needs attention":"Checked successfully")+" · "+new Date().toLocaleString()+". Refresh to update this snapshot.";
 });
});

for(const button of $$("[data-analytics-tab]"))button.addEventListener("click",()=>{
 for(const tab of $$("[data-analytics-tab]")){const active=tab===button;tab.classList.toggle("active",active);tab.setAttribute("aria-pressed",String(active));}
 for(const panel of $$("[data-analytics-panel]"))panel.hidden=panel.dataset.analyticsPanel!==button.dataset.analyticsTab;
 if(button.dataset.analyticsTab==="usage")renderUsage();
});
// Usage tab: the ux digest (same code as scripts/ux-digest.mjs) over the tracker's store files, read through /local/store.
// Past days are cached for the session; today is always re-read. New errors = not seen in the 28 days before the window.
const uxDayCache=new Map();let uxSpan=1,uxEpoch=0;
async function uxDay(date,today){
 if(!today&&uxDayCache.has(date))return uxDayCache.get(date);
 const data=[];
 for(let part=1;part<=9;part++){
  const r=await fetch(`/local/store?ns=ux-${date}${part>1?"-"+part:""}`,{cache:"no-store",credentials:"same-origin"});
  if(!r.ok){if(part===1)throw new Error("store "+r.status);break;}
  const d=(await r.json()).data;if(!d||!Object.keys(d).length)break;data.push(d);
 }
 const day={date,data};if(!today)uxDayCache.set(date,day);return day;
}
async function renderUsage(){
 const epoch=++uxEpoch,status=$("#ux-digest-status"),all=uxDays(new Date(),uxSpan+28),today=all.at(-1);
 status.textContent="Reading…";
 let days,ops=null,notify=null,local=null;
 const storeNs=ns=>fetch(`/local/store?ns=${ns}`,{cache:"no-store",credentials:"same-origin"}).then(r=>r.ok?r.json():{}).then(j=>j.data&&Object.keys(j.data).length?j.data:null).catch(()=>null);
 try{[days,ops,notify,local]=await Promise.all([Promise.all(all.map(d=>uxDay(d,d===today))),storeNs(OPS_NS),storeNs(NOTIFY_NS),fetch("/local/ollama/stats?days=7",{cache:"no-store",credentials:"same-origin"}).then(r=>r.ok?r.json():null).catch(()=>null)]);}
 catch{if(epoch===uxEpoch){status.textContent="Usage data is only on the laptop.";$("#ux-digest").replaceChildren();}return;}
 if(epoch!==uxEpoch)return;
 const screens=[{view:"home",name:"Home"},{view:"tools",name:"Tools"},...desktopTools().map(({view,name})=>({view,name}))];
 const d=uxDigest(days.slice(28),{before:days.slice(0,28),screens,ops,notify,local});
 for(const key of notifyOldKeys(notify))fetch("/local/store",{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify({ns:NOTIFY_NS,op:"delete",key})}).catch(()=>{}); // keeps the file under the store cap
 status.textContent=d.sessions?"":"No usage recorded yet.";
 renderUxBoard($("#ux-digest"),d);
}
for(const b of $$("[data-ux-span]"))b.addEventListener("click",()=>{
 uxSpan=Number(b.dataset.uxSpan);
 for(const x of $$("[data-ux-span]")){const on=x===b;x.classList.toggle("active",on);x.setAttribute("aria-pressed",String(on));}
 renderUsage();
});
// Automation and data health log: today's row in /local/store ns health-ops, refreshed hourly while the app is open
// (the TV keeps it open all day, so the last write of the day carries the end-of-day quota). Off the laptop/tailnet the
// store write fails and the recorder stops quietly. scripts/health-ops.mjs and safe-reload.mjs add the laptop-only parts.
let opsTimer=0;
async function recordOps(){
 try{const signedIn=!$("#desktop").hidden&&$("#auth-screen").hidden; // never call the account API signed out (a 401 opens the sign-in)
  const [local,remote]=await Promise.all([opsLocal(fetch),signedIn?opsApi(api):{}]);
  const part={...local,...remote,src:{...local.src,...remote.src},at:Date.now()};if(!signedIn)delete part.job;
  await opsWrite(part);opsTimer=setTimeout(recordOps,36e5);}
 catch{clearTimeout(opsTimer);}
}
setTimeout(recordOps,20000);
const externalConnections=[["Apple Notes & Reminders","Not connected · iPhone bridge required"]];
function renderExternalConnections(){for(const [label,status] of externalConnections){const row=node("p","",label+": "+status);$("#analytics-connections").append(row);}}
$("#refresh-stats").addEventListener("click",renderExternalConnections);
$("#refresh-stats").addEventListener("click",()=>{if(!$('[data-analytics-panel="usage"]').hidden)renderUsage();});
if(state.view === "analytics")$("#refresh-stats").click();

const implementationSummary=$(".implementation-summary");
const builtCapabilities=capabilities.filter(c=>c[1].startsWith("Built")).length;
implementationSummary.replaceChildren(node("strong","",`${builtCapabilities} of ${capabilities.length} capability groups built`));
const implementationBar=node("progress");implementationBar.max=capabilities.length;implementationBar.value=builtCapabilities;implementationBar.setAttribute("aria-label","Built capability groups");implementationSummary.append(implementationBar,node("span","","1 partially built · 2 not implemented. Connection health is checked separately."));
