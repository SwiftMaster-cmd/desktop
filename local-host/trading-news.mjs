// Delivers lines the paper books write to ~/.local/state/alpaca-bot/paper/notify.jsonl into chat, once each.
// The read position is kept in DATA_DIR so a restart neither repeats nor drops news.
import { readFile, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";

export async function deliverTradingNews({ dataDir, post, file = join(homedir(), ".local/state/alpaca-bot/paper/notify.jsonl") }) {
  const posFile = join(dataDir, "trading-news.pos.json");
  let size; try { size = (await stat(file)).size; } catch { return 0; }
  let pos = 0; try { pos = JSON.parse(await readFile(posFile, "utf8")).pos ?? 0; } catch { pos = size; } // first run: start from now
  if (pos > size) pos = 0; // file was replaced
  if (pos === size) { await writeFile(posFile, JSON.stringify({ pos })); return 0; }
  const buf = (await readFile(file)).subarray(pos), text = buf.toString("utf8"), end = text.lastIndexOf("\n");
  if (end < 0) return 0;
  let sent = 0;
  for (const line of text.slice(0, end).split("\n")) {
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (!["owner", "gabe"].includes(e.book) || !e.text) continue;
    await post(e.book, `📈 ${String(e.text).slice(0, 1500)}`); sent++;
  }
  await writeFile(posFile, JSON.stringify({ pos: pos + Buffer.byteLength(text.slice(0, end + 1)) }));
  return sent;
}
