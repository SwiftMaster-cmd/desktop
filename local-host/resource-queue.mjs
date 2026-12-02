// Resource queue: development runs that paused because the allowance wasn't there (ResourceWait) wait here
// and are resumed automatically, oldest first, once the allocator says their provider has room again.
// Nothing new is approved or started: only runs the owner already approved and started are resumed.
import { resources } from "./resources.mjs";

export function startResourceQueue({ engine, intervalMs = 60e3, log = () => {}, allocator = resources, isAgentBusy = () => false }) {
  const waiting = () => {
    try {
      const s = engine.snapshot().state;
      return s.runs.filter((r) => r.status === "paused" && r.resourceWait)
        .sort((a, b) => Date.parse(a.resourceWait.since) - Date.parse(b.resourceWait.since))
        .map((r) => ({ id: r.id, title: s.objectives.find((o) => o.id === r.objectiveId)?.title ?? "Development run", agent: r.resourceWait.agent, kind: r.resourceWait.kind, reason: r.reason, readyAt: r.resourceWait.readyAt, since: r.resourceWait.since }));
    } catch { return []; }
  };
  let busy = false;
  async function tick() {
    const res = typeof allocator === 'function' ? allocator() : allocator;
    if (busy || !res) return;
    busy = true;
    try {
      for (const item of waiting()) {
        // Interactive work retains priority when an allowance-paused background run becomes eligible again.
        if (await isAgentBusy(item.agent)) continue;
        const verdict = await res.decide({ kind: item.kind, providers: [item.agent] });
        if (!verdict.choice) continue;
        // One resume per tick: the stage gate re-checks and takes the lease, so slots are never oversubscribed.
        await engine.control({ runId: item.id, action: "resume", requestId: `resq-${item.id.slice(0, 8)}-${Date.now()}`, expectedVersion: engine.snapshot().state.version });
        log(`resource queue: resumed ${item.id} on ${item.agent}`);
        break;
      }
    } catch (e) { log(`resource queue: ${e.message}`); }
    finally { busy = false; }
  }
  (typeof allocator === 'function' ? allocator() : allocator)?.setQueueSource(waiting);
  const timer = setInterval(tick, intervalMs); timer.unref?.();
  return { tick, waiting, stop: () => clearInterval(timer) };
}
