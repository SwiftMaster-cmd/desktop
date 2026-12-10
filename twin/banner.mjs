// A small, permanent label so a screenshot of the twin is never mistaken for a real account.
const tag = document.createElement("a");
tag.className = "twin-tag";
tag.textContent = "Demo · made-up data";
tag.href = "#";
tag.setAttribute("aria-label", "This is a public demo with made-up data");
const css = document.createElement("style");
css.textContent = `.twin-tag{position:fixed;z-index:2147483000;right:calc(env(safe-area-inset-right,0px) + 8px);top:calc(env(safe-area-inset-top,0px) + 6px);padding:2px 8px;opacity:.75;border-radius:999px;font:600 11px/1.4 system-ui,sans-serif;letter-spacing:.02em;color:#ddd;background:rgba(30,30,30,.82);border:1px solid rgba(255,255,255,.12);text-decoration:none;pointer-events:none;backdrop-filter:blur(6px)}`;
const mount = () => document.body.append(css, tag);
document.body ? mount() : addEventListener("DOMContentLoaded", mount);
