// Together → Development: turn a planning room's PLAN.md into proposed objectives in the
// coordinated development engine, so Claude and Codex can be put to work on it.
// Proposing never approves or runs anything: the owner still configures, approves and starts each one.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";

const VISION = "Together plans";
function acceptanceFor(task, i) {
  const base={id:`check-${i+1}`,description:task.verify||`Owner confirms: ${task.title}`};
  // Explicit typed checks can be independently verified. Free-form prose stays manual.
  if(/^command\s+\[/i.test(task.verify??'')) {
    try { const command=JSON.parse(task.verify.replace(/^command\s+/i,''));if(Array.isArray(command)&&command.length&&command.every(v=>typeof v==='string'))return {...base,kind:'command',command}; } catch {}
  }
  const file=/^file\s+([^\r\n]+)$/i.exec(task.verify??'');
  // Prose after "file PLAN.md." is not a path; only a bare path is machine-checkable, the rest stays manual.
  if(file&&/^[\w./@+-]+$/.test(file[1].trim()))return {...base,kind:'file',path:file[1].trim()};
  return {...base,kind:'manual'};
}
const strip = (s) => String(s ?? "")
  .replace(/^\s*(?:\d+[.)]|[-*])\s*(?:\[[ xX]\]\s*)?/, "")
  .replace(/\*\*\[?(?:Claude|Codex|Owner)[^\]*]*\]?\*\*:?\s*/gi, "")
  .replace(/^\s*[[(](?:Claude|Codex|Owner)[^\])]*[\])]\s*:?\s*/i, "")
  .replace(/\*\*/g, "").trim();

// Sections of the plan by heading.
export function planSections(md) {
  const out = {}; let cur = null;
  for (const line of String(md).split("\n")) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) { cur = h[1].toLowerCase(); out[cur] = []; continue; }
    if (cur) out[cur].push(line);
  }
  return out;
}

// Open tasks → objective drafts. Done ("[x]") tasks are skipped; "Verify: …" becomes an acceptance check.
export function tasksFromPlan(md) {
  const sec = planSections(md), lines = sec.tasks ?? [], tasks = [];
  let cur = null;
  for (const line of lines) {
    if (/^\s*(?:\d+[.)]|[-*])\s+/.test(line) && !/^\s{2,}/.test(line)) {
      if (cur) tasks.push(cur);
      cur = /^\s*[-*]\s+\[[xX]\]/.test(line) ? null : { raw: line };
    } else if (cur && line.trim()) cur.raw += " " + line.trim();
  }
  if (cur) tasks.push(cur);
  return tasks.map((t, i) => {
    const text = strip(t.raw);
    const [what, verify] = text.split(/\s*\*?Verify:?\*?\s*/i);
    const label = /^(T\d+[a-z]?)[:.]\s*/i.exec(what);
    const body = label ? what.slice(label[0].length) : what;
    const title = (label ? label[1].toUpperCase() + " · " : "") + body.replace(/\s+/g, " ").split(/(?<=[.!?])\s/)[0].slice(0, 150);
    return { title: title || `Task ${i + 1}`, description: body.slice(0, 7900), verify: verify?.trim().slice(0, 1900) || null };
  }).filter((t) => t.description.length > 3);
}

export async function promoteRoom({ room, engine, repoPath }) {
  if (!room?.planDir) throw Object.assign(new Error("This conversation has no shared plan yet. Run a round first."), { status: 409 });
  const md = await readFile(join(room.planDir, "PLAN.md"), "utf8").catch(() => null);
  if (!md) throw Object.assign(new Error("PLAN.md couldn't be read."), { status: 404 });
  const tasks = tasksFromPlan(md);
  if (!tasks.length) throw Object.assign(new Error("The plan has no open tasks to send. Ask them to fill in Tasks first."), { status: 409 });
  const sections = planSections(md);
  const goal = (sections.goal ?? []).join("\n").trim().slice(0, 3000);
  const research = ['context found','decisions','challenges'].flatMap(k => {
    const text = (sections[k]??[]).join('\n').trim();
    return text ? [`${k}: ${text.slice(0,1800)}`] : [];
  });
  const cmd = (body) => engine.command({ ...body, requestId: "together-" + randomUUID(), expectedVersion: engine.snapshot().state.version });
  const s = () => engine.snapshot().state;
  let vision = s().visions.find((v) => v.title === VISION);
  if (!vision) vision = (await cmd({ action: "createVision", title: VISION, description: "Plans worked out with Codex and Claude in Together." })).result;
  const projectTitle = String(room.title || "Together plan").slice(0, 160);
  let project = s().projects.find((p) => p.visionId === vision.id && p.title === projectTitle);
  if (!project) project = (await cmd({ action: "createProject", visionId: vision.id, title: projectTitle, description: goal || `From Together: ${projectTitle}` })).result;
  const created = [], objectiveIds = [];
  for (const [i, t] of tasks.entries()) {
    const sourceProposalId = 'together_' + createHash('sha256').update(JSON.stringify([room.id, t, goal, research])).digest('hex');
    const proposal = {
      action: "proposeObjective", projectId: project.id, title: t.title, description: t.description,
      intendedOutcome: t.verify ? `${t.description.slice(0, 600)}\n\nDone when: ${t.verify}` : t.description,
      currentCapabilities: research,
      acceptanceCriteria: [acceptanceFor(t,i)],
      repoPath, sourceRoomId: room.id, sourceProposalId,
      estimates: { estimatedTokens: null, estimatedDurationMs: null, estimatedCostCents: null, basis: "Not estimated yet; from a Together plan." },
    };
    // A source ID identifies provenance, not immutable content: an owner may have edited the old objective.
    const projected = ['projectId','title','description','intendedOutcome','currentCapabilities','acceptanceCriteria','repoPath','estimates'];
    const existing = s().objectives.find(o => o.sourceRoomId === room.id && o.sourceProposalId === sourceProposalId && projected.every(k=>JSON.stringify(o[k])===JSON.stringify(proposal[k])) && !o.dependencies?.length && !o.requiredChanges?.length && !o.affectedSystems?.length && ['priority','complexity','risk','uncertainty','urgency'].every(k=>o[k]===3));
    if (existing) { objectiveIds.push(existing.id); continue; }
    const r = await cmd(proposal);
    created.push(r.result.id); objectiveIds.push(r.result.id);
  }
  return { visionId: vision.id, projectId: project.id, created: created.length, skipped: tasks.length - created.length, total: tasks.length, objectiveIds };
}
