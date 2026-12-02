# Together development orchestration

The owner’s local Desktop hosts real Codex and Claude processes. Hosted Development remains an authenticated planning and evidence bridge; it cannot run laptop processes. Together discussion never implicitly approves execution.

## Milestones

- [x] Independent chat controllers, scoped Stop, and shared process-safe task claims.
- [x] Vision → Project → Objective → Cycle → Stage hierarchy with versioned owner approvals.
- [x] Configurable P/E/R sequences, deterministic strategy and acceptance-driven stopping.
- [x] Real Git worktrees, checkpoints, verification commands, parallel independent objectives, pause/cancel, recovery, reconciliation and rescue-branch rollback.
- [x] Together plan promotion and Firebase-authenticated Development evidence archive.
- [x] Unknown usage, missing provider windows and notional subscription cost remain distinguishable from measured zero.
- [ ] Activate the rebuilt local service and verify a native-provider stage on the laptop.

## Automatic Together handoff work

- [x] Inspect existing promotion, resource selection, ownership and chat state.
- [x] Fix command confinement, verification tree integrity and resume allocation blockers.
- [x] Add durable owner-authorized queue and room-scoped live handoff status.
- [x] Verify resource selection, waiting, recovery, controls and full handoff execution in disposable repositories.
- [x] Build and validate the local app.
- [ ] Activate on the laptop; the managed session's user-service bus is denied.

## Authority and state

The local canonical state is `DESKTOP_DATA/development-orchestration.sqlite`; claims and task history use `agent-coordination.sqlite`. SQLite transactions arbitrate simultaneous changes. Stable request IDs and expected versions protect owner commands and controls. Objective edits invalidate approval. Approvals bind scope, acceptance criteria, configuration and resource allocations.

`/local/orchestration/*` and Together handoff routes use the existing loopback/Tailscale owner boundary, host checks and same-origin mutation checks. No public tunnel or guest can invoke the engine. Discussion and execution authorization remain separate. Manual Development retains Configure, Approve and Run; Together's explicit Send to Development action captures the plan and authorizes a bounded allocation with automatic participant selection. Native provider login is reused without inheriting API keys. Development stage profiles exclude external mutation-capable MCP tools; planning/review and execution have different native tool permissions.

## Execution and evidence

Each objective starts from a clean Git repository in its own branch/worktree. Dirty source is preserved and blocks setup. Dependent objectives wait for verified prerequisites reconciled into source. Stage receipts retain work, discoveries, decisions, changes, reported tests, issues, recommendations and native usage where exposed. The harness separately runs owner-approved command acceptance in bubblewrap with a private filesystem, network and environment; a missing or denied sandbox leaves acceptance unverified. File acceptance must refer to a Git-captured artifact. Checks that change the verified Git tree preserve their outputs but cannot complete or reconcile that tree. Declared manual criteria require explicit owner evidence.

Configured cycles are upper bounds. Strategy runs after each stage. Scope/agent changes outside the approved sequence pause for a new allocation. Paused or interrupted stages do not retry automatically. Only allowance-paused runs can be resumed by the existing resource queue; an owner pause clears that queue marker. Source reconciliation requires a separate owner action, a clean unchanged source branch and successful checks on the integrated candidate. No deployment is performed. Rollback changes the isolated worktree and preserves a rescue branch.

Unknown provider counters and monetary figures are `null`; zero means a real reported zero. Claude subscription cost is notional, not billed spend. A previously reported weekly window remains required after a partial event; a provider that only exposes one window is not assumed to have a weekly limit. Native call/time limits remain separate from provider allowances.

## Existing infrastructure and future contracts

`/local/together/promote` remains proposal-only. The explicit `/local/together/handoff` action captures open tasks, research, decisions, acceptance and source identity into durable local `handoffs`. It prefers the provider with the most reported headroom within existing resource policy, waits for that participant's other work, and starts automatically when the checkout, prerequisites and development slot are ready. Unknown resources remain queued. Repeated requests and recovery attach to the original run rather than duplicating it. Scope changes cannot inherit the captured authorization. Each objective is bounded to at most twelve stages, two cycles and one hour, with one concurrent objective; strategy can stop earlier. No paid API fallback, automatic reconciliation or deployment is added. Allowance recovery uses the same participant-idle guard. Owner pause/cancel removes automatic eligibility.

Together displays actual room-scoped server receipts while its separate planning composer remains usable. Cards restore on reload, poll independently, and include Pause, Resume, Cancel and Open Development. A normal conversation or a model's claim to have sent work creates no queue entry. Explicit `Verify: command ["npm","test"]` or `Verify: file relative/path` becomes an executable/file criterion; other prose stays manual. The existing Development proposal importer preserves proposal IDs. Archive synchronization uses the existing verified Firebase identity, private account-specific R2 Development archive, immutable revisions and ETag writes. Archived reports cannot grant local approval or become a cloud execution queue.

`src/development-strategy.mjs` exports versioned contracts for Resource Tracking, Resource Management, Overnight Learning, Development Discernment and Optimization. Engine events carry sequence, source, objective/run/stage identity, plan version, scope digest and artifact/checkpoint references. Consumers may recommend strategies or learn from evidence; they cannot rewrite execution history or expand owner authorization.

## Validation and activation

Queued Together tasks expose structured blockers for provider allowance, worker activity, the development slot, prerequisites, source readiness and changed scope. The card shows a short blocker summary, actions that can clear each blocker, the last check time and the actual automatic retry interval. Resource estimates do not promise execution at that time. Execution remains explicitly not started until stage evidence exists.

`POST /local/together/handoffs/check` accepts `{sessionId,id?}` under the same owner/origin boundary as other queue mutations. It serializes a fresh check of existing queued work in that room or task. It cannot submit a plan, change scope, switch a requested worker, resume owner-paused work, or duplicate a run. Check now is offered for queued tasks without a run; existing allowance-paused runs remain with the separate 60-second resource queue. Diagnostic check/estimate timestamps persist without creating repeated state-change events. Read-only status polling remains separate from dispatch.

Explicit owner commands in the Together composer now use the same durable queue as the handoff button. A small complete-imperative grammar recognizes commands such as `Send the need for update to codex`, `Hand off to Claude`, and `Send to Development`; questions, quotations, conditions and ordinary discussion remain planning. Named workers constrain resource policy and execution authorization to that worker. The server returns a `together_handoff` receipt without invoking a planning model, saves the user command and a Development-authored receipt in chat history, and restores live queue cards. Stable request IDs prevent duplicate submissions after retries. A queue receipt remains available even if chat history is full. Old named-worker choices also use this queue rather than opening a separate chat.

Focused tests exercise actual temporary Git repositories and verification executables with deterministic provider fixtures. Native stream parsers and owner HTTP dispatch have separate tests. These tests do not claim a live Codex/Claude inference was verified. Build with `npm run build` and validate with `npm run validate:site`.

Run `node scripts/safe-reload.mjs` from the repository on the laptop to activate. It waits until Claude, Codex, Together, tracked tasks and orchestration runs are observably idle for fifteen seconds. Failed or denied observations never authorize a restart. The current managed session cannot access the user service bus or send approval-gated desktop input, so activation and browser/native-provider verification remain pending.
