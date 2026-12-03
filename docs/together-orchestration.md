# Together development orchestration

The owner’s local Desktop hosts real Codex and Claude processes. Hosted Development remains an authenticated planning and evidence bridge; it cannot run laptop processes. Together discussion never implicitly approves execution.

## Canonical nine-step loop

`local-host/development-loop.mjs` defines the shared ordering. Together handoff snapshots expose each step's recorded state; the collapsed card keeps the detail available without treating a verified worktree as a deployed release.

1. Together discussion.
2. Shared `PLAN.md` with bounded tasks and explicit acceptance.
3. Durable server handoff receipt from the owner's send action.
4. Captured objectives, scope and bounded allocation.
5. Resource admission, worker availability and source/dependency checks.
6. Isolated implementation and configured planning/review stages.
7. Independently checked acceptance, including owner evidence for declared manual criteria.
8. Git checkpoint and authorized integration/push evidence.
9. A durable result message in the original Together room, included in the next planning turn.

“Send to Development” retains isolated execution without automatic integration or push. The separate explicit **Send, integrate and push** action captures release permission for those exact tasks; replaying its request with different permission is rejected. The engine then rechecks approval, candidate acceptance and unchanged source before integration, and pushes only the recorded integrated commit to the recorded branch. It never forces a push or claims runtime deployment. Host `AUTO_INTEGRATE=0` / `AUTO_PUSH=0` can disable these actions. Manual Development runs require explicit host `AUTO_INTEGRATE=1` / `AUTO_PUSH=1` for automatic release; direct owner reconciliation remains available.

Completed-run recovery and successful manual acceptance reconnect to authorized release. Failed pushes retry without repeating provider stages or integration; unfinished release stays distinguishable from a completed implementation. In-flight release prevents an ordinary host refresh. Step 9 updates one server-authored message per run as evidence changes, including failures, and retries delivery without starting a model turn. A full planning history leaves feedback visibly blocked rather than reporting delivery. Provider result schemas and stable run/cycle/stage receipt attribution connect native results to acceptance and the usage ledger.

`test/development-loop.test.mjs` drives all nine connections through real HTTP, persistent room/engine state, actual Git worktrees, acceptance, a local bare origin, recovery and a subsequent planning turn. Providers are deterministic fixtures; this proves component connectivity without spending allowance or pushing a user remote. Live provider receipts and production activation remain separate evidence.

## Milestones

- [x] Independent chat controllers, scoped Stop, and shared process-safe task claims.
- [x] Vision → Project → Objective → Cycle → Stage hierarchy with versioned owner approvals.
- [x] Configurable P/E/R sequences, deterministic strategy and acceptance-driven stopping.
- [x] Real Git worktrees, checkpoints, verification commands, parallel independent objectives, pause/cancel, recovery, reconciliation and rescue-branch rollback.
- [x] Together plan promotion and Firebase-authenticated Development evidence archive.
- [x] Unknown usage, missing provider windows and notional subscription cost remain distinguishable from measured zero.
- [x] Confirm native-provider stage receipts on the laptop (live runs have completed P/E/R stages).
- [ ] Complete a production objective through accepted release and runtime-version evidence.

## Automatic Together handoff work

- [x] Inspect existing promotion, resource selection, ownership and chat state.
- [x] Fix command confinement, verification tree integrity and resume allocation blockers.
- [x] Add durable owner-authorized queue and room-scoped live handoff status.
- [x] Verify resource selection, waiting, recovery, controls and full handoff execution in disposable repositories.
- [x] Build and validate the local app.
- [x] Confirm the running laptop host is accessible; service control and live status are available.

## Authority and state

The local canonical state is `DESKTOP_DATA/development-orchestration.sqlite`; claims and task history use `agent-coordination.sqlite`. SQLite transactions arbitrate simultaneous changes. Stable request IDs and expected versions protect owner commands and controls. Objective edits invalidate approval. Approvals bind scope, acceptance criteria, configuration and resource allocations.

`/local/orchestration/*` and Together handoff routes use the existing loopback/Tailscale owner boundary, host checks and same-origin mutation checks. No public tunnel or guest can invoke the engine. Discussion and execution authorization remain separate. Manual Development retains Configure, Approve and Run; Together's explicit Send to Development action captures the plan and authorizes a bounded allocation with automatic participant selection. Native provider login is reused without inheriting API keys. Development stage profiles exclude external mutation-capable MCP tools; planning/review and execution have different native tool permissions.

## Execution and evidence

Each objective starts from a clean Git repository in its own branch/worktree. Dirty source is preserved and blocks setup. Dependent objectives wait for verified prerequisites reconciled into source. Stage receipts retain work, discoveries, decisions, changes, reported tests, issues, recommendations and native usage where exposed. The harness separately runs owner-approved command acceptance in bubblewrap with a private filesystem, network and environment; a missing or denied sandbox leaves acceptance unverified. File acceptance must refer to a Git-captured artifact. Checks that change the verified Git tree preserve their outputs but cannot complete or reconcile that tree. Declared manual criteria require explicit owner evidence.

Configured cycles are upper bounds. Strategy runs after each stage. Scope/agent changes outside the approved sequence pause for a new allocation. Paused or interrupted stages do not retry automatically. Only allowance-paused runs can be resumed by the existing resource queue; an owner pause clears that queue marker. Source reconciliation requires owner permission captured by the full-loop action or a separate owner action, a clean unchanged source branch and successful checks on the integrated candidate. No runtime deployment is performed. Rollback changes the isolated worktree and preserves a rescue branch.

Unknown provider counters and monetary figures are `null`; zero means a real reported zero. Claude subscription cost is notional, not billed spend. A previously reported weekly window remains required after a partial event; a provider that only exposes one window is not assumed to have a weekly limit. Native call/time limits remain separate from provider allowances.

## Existing infrastructure and future contracts

`/local/together/promote` remains proposal-only. The explicit `/local/together/handoff` action captures open tasks, research, decisions, acceptance and source identity into durable local `handoffs`. It prefers the provider with the most reported headroom within existing resource policy, waits for that participant's other work, and starts automatically when the checkout, prerequisites and development slot are ready. Unknown resources remain queued. Repeated requests and recovery attach to the original run rather than duplicating it. Scope changes cannot inherit the captured authorization. Each objective is bounded to at most twelve stages, two cycles and one hour, with one concurrent objective; strategy can stop earlier. Ordinary handoffs do not authorize reconciliation or push; the explicit full-loop action does. No paid API fallback or runtime deployment is added. Allowance recovery uses the same participant-idle guard. Owner pause/cancel removes automatic eligibility.

Together displays actual room-scoped server receipts while its separate planning composer remains usable. Cards restore on reload, poll independently, and include Pause, Resume, Cancel and Open Development. A normal conversation or a model's claim to have sent work creates no queue entry. Explicit `Verify: command ["npm","test"]` or `Verify: file relative/path` becomes an executable/file criterion; other prose stays manual. The existing Development proposal importer preserves proposal IDs. Archive synchronization uses the existing verified Firebase identity, private account-specific R2 Development archive, immutable revisions and ETag writes. Archived reports cannot grant local approval or become a cloud execution queue.

`src/development-strategy.mjs` exports versioned contracts for Resource Tracking, Resource Management, Overnight Learning, Development Discernment and Optimization. Engine events carry sequence, source, objective/run/stage identity, plan version, scope digest and artifact/checkpoint references. Consumers may recommend strategies or learn from evidence; they cannot rewrite execution history or expand owner authorization.

## Validation and activation

Queued Together tasks expose structured blockers for provider allowance, worker activity, the development slot, prerequisites, source readiness and changed scope. The card shows a short blocker summary, actions that can clear each blocker, the last check time and the actual automatic retry interval. Resource estimates do not promise execution at that time. Execution remains explicitly not started until stage evidence exists.

`POST /local/together/handoffs/check` accepts `{sessionId,id?}` under the same owner/origin boundary as other queue mutations. It serializes a fresh check of existing queued work in that room or task. It cannot submit a plan, change scope, switch a requested worker, resume owner-paused work, or duplicate a run. Check now is offered for queued tasks without a run; existing allowance-paused runs remain with the separate 60-second resource queue. Diagnostic check/estimate timestamps persist without creating repeated state-change events. Read-only status polling remains separate from dispatch.

Explicit owner commands in the Together composer now use the same durable queue as the handoff button. A small complete-imperative grammar recognizes commands such as `Send the need for update to codex`, `Hand off to Claude`, and `Send to Development`; questions, quotations, conditions and ordinary discussion remain planning. Named workers constrain resource policy and execution authorization to that worker. The server returns a `together_handoff` receipt without invoking a planning model, saves the user command and a Development-authored receipt in chat history, and restores live queue cards. Stable request IDs prevent duplicate submissions after retries. A queue receipt remains available even if chat history is full. Old named-worker choices also use this queue rather than opening a separate chat.

Focused tests exercise actual temporary Git repositories and verification executables with deterministic provider fixtures. Native stream parsers and owner HTTP dispatch have separate tests. These tests do not claim a live Codex/Claude inference was verified. Build with `npm run build` and validate with `npm run validate:site`.

Run `node scripts/safe-reload.mjs` from the repository on the laptop to activate after work is idle, or use the host's manual update action. Host refresh mode is an owner preference and is not changed by development completion. Failed or denied observations never authorize an ordinary restart. A build receipt is not a running-version receipt.
