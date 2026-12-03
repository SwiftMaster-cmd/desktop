# Executive coordination

The existing `run_intelligence_heartbeat` now coordinates registered cognitive operations using the original account-owned archive, source snapshots, queue, leases, Activity Stream and execution receipts. It adds no independent worker, dashboard, data store, provider or spending authorization.

## Installed operations

- **Verify:** compare permitted observed source identities/versions with dependent output evidence. Unreadable, missing, outside-scope and malformed versions remain distinct; this is not general fact checking.
- **Reconcile:** identify affected insights and exact composition/output pairs, preserve corrected records, and retain unresolved work in the existing queue. Successful identification does not rewrite an interpretation or mark stale content fresh. Existing permitted composition refresh remains a separate path with its original receipt.
- **Prioritize:** sort eligible technical work using existing queue priorities, mode, source access, retry windows, configured AI sharing and spending limits. Deferred items retain reasons. Descriptive registry priorities do not silently change execution policy; no user-life scores are generated.
- **Recall:** an explicit `request_intelligence_work` with `type: recall` and a meaningful `query` uses the original Recall runner and briefing service. It adds one actual Recall receipt and registry association, not a duplicate execution receipt. It can run without an AI key or model budget, but automatic Recall respects pause, rest/vent mode and permitted briefing sources. A missing explicit topic is a reason to defer, not invent a retrieval question. Manual Recall is unchanged.

Each technical operation records its registered output shape, definition version, bounded source evidence and coverage in `runs`; registry history points to those original receipts. Server-checked algorithm validation proves the technical contract and identity provenance, not semantic truth. Changed decisions receive new unique receipt IDs; unchanged state reuses prior evidence without extra algorithm receipts/events. No legacy generation is retroactively attributed to cognitive operations.

`get_heartbeat_summary` and `get_intelligence_work` expose the latest `executive` decision, receipt references, unresolved identities and deferral reasons. Existing execution history shows technical results. Cognitive Operations distinguishes standalone Recall from heartbeat algorithms and keeps owner confirmation explicit for Consolidate. No new interface or dashboard was created.

## Seven outdated insights with an empty queue

The previous worker keyed a review job by the stale-set fingerprint. Once that general-generation job completed, `queueWork` returned the completed entry forever for the same fingerprint. Generating different output IDs did not revise the original stale insights. The freshness list therefore remained stale while the ready queue was empty. A stale local queue snapshot also delayed newly created work until a later tick.

Coordination now reuses the matching review entry as explicitly deferred, with exact unresolved output identities and a preservation/reassessment reason. It never blindly retries an uncertain provider submission or continuously regenerates generic content. Source-version reconciliation remains required. When the detected set changes, old coordination entries are superseded with that explanation; when it is no longer detected, the entry is closed without asserting that the algorithm rewrote source content. Unavailable Intelligence metadata preserves the previously known identities with unavailable coverage.

Claimed and uncertain original attempts are exceptions to dependency deferral. An uncertain review job keeps its original state, version, submission/request identity, notice, reservation and receipts, so the existing worker can recover a durable publication receipt that arrives on a later tick without another provider request. Changes to the stale set do not settle that submission's outcome. Ordinary deferred coordination entries can still be replaced or closed. After a known generic publication is recovered, its successful receipt is retained separately from the original uncertain receipt; still-stale insights remain deferred for actual reassessment, not silently marked fresh. Unchanged ticks reuse technical evidence. `test/executive-review-recovery.test.mjs` exercises delayed complete/publication-pending recovery, repeat ticks, changed/resolved dependencies and source/budget preservation with synthetic accounts and zero provider calls.

`get_intelligence_refresh_status` now reads existing worker configuration/tick evidence when available instead of always claiming there is no background service. Worker availability and source freshness are independent: `needsRefresh` can remain true with a configured, functioning worker and deferred unresolved outputs. A failed worker-metadata read returns unknown, not disabled.

## Execution and privacy boundaries

The original schedule and owner configuration are unchanged. The optional per-call `deterministicOnly: true` suppresses model and composition refresh for that tick; it cannot enable sources, change permissions, spend money or alter future ticks. Explicit permitted Recall can still execute. Pause and exclusive account/tick leases remain authoritative. Existing model and publication gates still recheck source versions and owner controls.

Technical receipts store identifiers, version comparisons and decision evidence, not source text, user priorities, credentials or another copy of personal records. Technical result pages are bounded to 100 references/candidates with explicit truncation coverage; source scans, queue/history/archive capacities retain their existing limits. Blocked high-priority work cannot starve eligible work behind the candidate bound. Storage-capacity failures preserve history and require export rather than trimming it.

No insights, user corrections, locks or source histories are modified by the technical stages. Reconciliation does not approve inferences, invent obligations or create reminders. Consolidate is always deferred for owner confirmation and has no automatic merge path.

## Remaining phases

Phase 2 is partial: [Typed Discover](typed-discover.md) validates actual automatic Radar publications through their existing AI call, publisher and original work receipt. No extra request or provider is introduced. Connect, Compress and Reflect adapters and targeted stale-insight reassessment remain planned, with deterministic alternatives where sufficient, exact contracts and existing budget/sharing gates. A general dashboard generation is never relabeled as all four operations.

Phase 3 remains planned: evidence-based relevance disposition against current circumstances, mode, established priorities and user feedback, deciding present/retain/defer/review without new obligations. The current mode and privacy gates are preserved; no complete adaptive-relevance evaluator is claimed.

Synthetic tests cover the stale-job failure, unchanged and mode-cycle deduplication, original receipts/registry contracts, topic Recall, pause/modes/permissions, unavailable and malformed evidence, budget constraints, account isolation, concurrency and bounded candidate ordering. Live verification uses a deterministic-only tick, then checks actual receipt identities and unchanged source versions/budget. Mobile QA uses the synthetic existing Cognitive Operations page.
