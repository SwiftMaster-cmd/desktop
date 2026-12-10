#!/usr/bin/env node
// Daily or weekly digest of the ux tracker's store files (DATA_DIR/view-store/ux-YYYY-MM-DD[-N].json).
//   node scripts/ux-digest.mjs [--week] [--date YYYY-MM-DD] [--dir path/to/view-store] [--json]
// Day digest by default (the given date, default today). New errors = not seen in the 28 days before the window.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { digest, digestText, dayList } from "../public/ux-digest.mjs";
import { getDesktopTools } from "../src/desktop-views.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2), opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const week = args.includes("--week"), json = args.includes("--json");
const dir = path.resolve(opt("--dir") ?? path.join(process.env.DATA_DIR ?? process.env.DESKTOP_DATA ?? path.join(root, "../desktop-local"), "view-store"));
const dateArg = opt("--date");
if (dateArg && !/^\d{4}-\d\d-\d\d$/.test(dateArg)) { console.error("--date wants YYYY-MM-DD"); process.exit(2); }
const end = dateArg ? new Date(dateArg + "T12:00:00") : new Date();

const files = await fs.readdir(dir).catch(() => []);
async function load(date) {
  const names = files.filter((f) => f === `ux-${date}.json` || new RegExp(`^ux-${date}-\\d\\.json$`).test(f)).sort();
  const data = [];
  for (const f of names) { try { data.push(JSON.parse(await fs.readFile(path.join(dir, f), "utf8"))); } catch { console.error(`skipped unreadable ${f}`); } }
  return { date, data };
}
const span = week ? 7 : 1, all = dayList(end, span + 28);
const days = await Promise.all(all.slice(28).map(load)), before = await Promise.all(all.slice(0, 28).map(load));
const screens = [{ view: "home", name: "Home" }, { view: "tools", name: "Tools" }, ...getDesktopTools(true).map(({ view, name }) => ({ view, name }))];
const ops = await fs.readFile(path.join(dir, "health-ops.json"), "utf8").then(JSON.parse).catch(() => null);
const notify = await fs.readFile(path.join(dir, "ux-notify.json"), "utf8").then(JSON.parse).catch(() => null);
const d = digest(days, { before, screens, ops, notify });
if (!days.some((x) => x.data.length)) console.error(`no ux files for ${days[0].date}${span > 1 ? " → " + days.at(-1).date : ""} in ${dir}`);
console.log(json ? JSON.stringify(d, null, 2) : digestText(d, week ? "Weekly UX digest" : "Daily UX digest"));
