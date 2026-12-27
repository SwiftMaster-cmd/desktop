import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
test("open music dock is an opaque, scrollable sheet over a dimmed chat", () => {
  const rule = css.match(/\.ct-music-dock:not\(\.is-tucked\)\{([^}]*)\}/)?.[1] ?? "";
  assert.match(rule, /background:var\(--surface[^;]*!important/);
  assert.match(rule, /max-height:calc\(100% - 16px\)/);
  assert.match(rule, /overflow-y:auto/);
  assert.match(rule, /100vmax/);
});
