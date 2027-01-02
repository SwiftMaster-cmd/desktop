// A read-only copy of the platform's committed code for members' room AIs (owner Jan 2: "read permissions, limit write").
// Only git-tracked files at HEAD (no data, no Vault, no .git history). Refreshed when HEAD moves. Files are 0444 so a
// member's AI can read and learn the code; their own changes go in their lane, and the owner (via Claude) filters merges.
import { execFile } from "node:child_process";
import { mkdir, rm, rename, readFile, writeFile, chmod, readdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
const exec = promisify(execFile);

export function createPlatformCopy({ repo, dir, execImpl = exec }) {
  let busy = null;
  async function lock(d) { for (const e of await readdir(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) { await lock(p); await chmod(p, 0o555); } else if (e.isFile()) await chmod(p, 0o444); } }
  async function unlock(d) { await chmod(d, 0o755).catch(() => {}); for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) if (e.isDirectory()) await unlock(join(d, e.name)); }
  async function refresh() {
    const head = (await execImpl("git", ["-C", repo, "rev-parse", "HEAD"])).stdout.trim();
    const stamp = await readFile(join(dir, ".head"), "utf8").catch(() => "");
    if (stamp.trim() === head) return dir;
    const tmp = `${dir}.new-${process.pid}`; await unlock(tmp); await rm(tmp, { recursive: true, force: true }); await mkdir(tmp, { recursive: true });
    const tar = join(tmp, "..", `.platform-${process.pid}.tar`);
    await execImpl("git", ["-C", repo, "archive", "--format=tar", "-o", tar, head]);
    await execImpl("tar", ["-xf", tar, "-C", tmp]); await rm(tar, { force: true });
    await writeFile(join(tmp, ".head"), head + "\n");
    await lock(tmp); await chmod(tmp, 0o555);
    await unlock(dir); await rm(dir, { recursive: true, force: true }); await rename(tmp, dir);
    return dir;
  }
  return { dir, refresh: () => (busy ??= refresh().finally(() => { busy = null; })) };
}
