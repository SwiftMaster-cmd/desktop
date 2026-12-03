# Cognitive Operation Registry

The registry describes intelligence capabilities and associates their evidence with **existing** execution receipts. Recall now has an explicit algorithmic runner through the existing briefing and receipt services; see [Recall](recall.md). Verify, Reconcile and Prioritize now execute technical algorithms inside the existing heartbeat; Recall can also service explicit permitted topic jobs there. Discover now validates actual automatic Radar publications through the same worker; see [Typed Discover](typed-discover.md). The other four entries remain contracts without execution adapters. See [Executive coordination](executive-function.md). There is no generic executor, model router, provider installation or new scheduler.

Open Desktop → Tools → **Cognitive Operations**, or `/?view=cognitive`. The catalogue supports search, declared-method and priority filters. Open a card for its input/output contracts, evidence requirements, referenced capabilities, cost assumptions and versioned history. Priority and estimate metadata can be edited on demand. Evidence history is inspected rather than manually maintained by the user.

## Registered operations

| ID | Purpose | Declared method | Default priority | Relative resource estimate |
| --- | --- | --- | --- | --- |
| `recall` | Retrieve relevant established context | Algorithm | High | Low |
| `connect` | Identify supported cross-record relationships | External AI | Normal | Medium |
| `discover` | Introduce varied, unfamiliar possibilities | External AI | Normal | Medium |
| `verify` | Check source identity, version and freshness | Algorithm | High | Low |
| `reconcile` | Find dependent outputs affected by changed sources | Algorithm | High | Medium |
| `compress` | Summarize with provenance, omissions and uncertainty | External AI | Low | Medium |
| `prioritize` | Order technical intelligence work from documented constraints | Algorithm | Normal | Low |
| `consolidate` | Use the existing history-preserving duplicate merge workflow | Algorithm | Low | Medium |
| `reflect` | Offer tentative, sourced understanding appropriate to conversational mode | External AI | Low | Medium |

`algorithm`, `local-llm` and `external-ai` are the method vocabulary. No initial operation is assigned a local LLM because none is configured by this feature. A method declaration describes the intended work; it neither selects a provider nor proves that an operation runner exists. Recall returns `runner.enabled: true` when its installed `run_cognitive_recall` action is available. All other entries retain `runner.enabled: false` because that field describes a standalone action. The additive `heartbeatRunner` advertises Verify, Reconcile, Prioritize, conditional Recall and actual automatic Radar Discover within the existing heartbeat; it does not grant new permissions or create a schedule.

Each definition contains a stable ID/name/purpose, definition version, JSON Schema input/output contracts, default priority, resource estimate with rationale, evidence requirements, identified validation checks and existing action references. Discovery resolves those references against the live tool catalogue. References do not imply adapter compatibility: inspect each existing action’s actual `get_schema` contract before using it.

Estimates are qualitative defaults, **not measurements**. Tokens, duration and USD cost start as `null` (unknown). Any supplied numeric estimate requires an explicit basis and bounded valid numbers. Descriptive metadata cannot change spending limits, worker priority, permissions, execution methods or routing. No user-life scores or fictitious usage data are generated.

`verify` covers existing source/version/freshness checks; it does not claim to fact-check arbitrary assertions or make external web requests. Reflection and discovery contracts preserve uncertainty, user feedback and conversational modes without manufacturing tasks.

## MCP interface

The five registry metadata actions and the explicit Recall runner are exposed directly by the Desktop MCP server, through `get_capabilities`/`get_schema`, and through the existing `manage_desktop` wrapper. All registry data operations require the existing linked Firebase identity and account scope.

| Action | Behavior |
| --- | --- |
| `get_cognitive_operation_registry` | Compact list with optional method/priority filters, contracts summary, descriptive estimates and recorded status |
| `get_cognitive_operation` | Full definition, exact contracts, requirements, live action availability and execution state |
| `get_cognitive_operation_history` | Definition revisions and cursor-paginated associations with original execution receipts |
| `update_cognitive_operation` | Version-checked updates to priority/resource estimates only |
| `link_cognitive_operation_receipt` | Idempotently associate evidence from an existing account-owned execution receipt after work was actually performed elsewhere |
| `run_cognitive_recall` | Manually retrieve topic-relevant saved records through `get_context` and atomically record its original intelligence receipt and registry association |

First discover the live schema:

```json
{"tool":"get_cognitive_operation"}
```

Then inspect the contract:

```json
{"operationId":"recall"}
```

A metadata update uses the version just read and a stable retry key:

```json
{
  "operationId":"recall",
  "expectedVersion":1,
  "changes":{"priority":"normal"},
  "requestId":"cognitive-metadata-example-0001"
}
```

The metadata calls above do not enqueue or execute work. The existing heartbeat performs its own deterministic coordination, and `request_intelligence_work` can queue an explicit `recall` topic. `run_cognitive_recall` is the separate, manually invoked retrieval action. There is intentionally no `execute_cognitive_operation`, routing, provider setup or registry schedule action.

## Execution evidence and validation

Use `get_intelligence_execution_receipts` to inspect an existing receipt before linking it. The registry stores an association, **not a duplicate execution record**. Original execution receipts remain authoritative; native adapters add their typed evidence to the existing receipt at completion. An association identifies its exact operation definition version, original receipt ID, selected source/output identities, reported checks, actor and server-generated link time.

`sourceReferences` and `outputIds` must be unique bounded subsets of identities already in that receipt; at least one is required for externally linked evidence. Native Discover permits a validated empty protected-output result; its original receipt retains the exact supplied source map. Native Recall permits zero record identities when its actual receipt retains explicit source coverage for a no-match or unavailable-source attempt. Reconciliation aggregates may cite the exact affected record identities in their existing composition results. Arbitrary references, another account’s receipt, missing/ambiguous receipt IDs, duplicate associations and stale definition versions are rejected.

`validationStatus` is `unreviewed`, `passed` or `failed`. A reported pass requires every declared check to be present and passed, plus an existing successful receipt. For reconciliation aggregates every component must have succeeded or remained unchanged. Failed validation requires a failed check. Failed, deferred, retry or uncertain executions cannot be promoted to successful validation.

Externally linked validation remains explicitly **provider-reported**. Native technical stages are labeled **server-checked algorithm** and expose their registered output plus source/dependency evidence in the original receipt. Reconcile completion means dependency identification, not semantic resolution or content changes. Native Discover links are labeled **server-checked publication** and retain exact accepted recommendation identities/versions and typed fields; semantic novelty, familiarity and truth remain unverified. Native Recall links are labeled **server-checked retrieval contract** and validate source identities/output shape, not factual truth. The server enforces identity/version consistency and these status/check rules; it does not independently verify reasoning, semantically validate arbitrary operation outputs, confirm inferences as personal facts, or infer that every operation happened merely because a broad intelligence run completed. Existing source-editing tools retain their own validation, lock and interpretation-review protections.

Execution status starts as `not-recorded`; successful native Recall uses `executed`. Legacy receipts are never automatically attributed. Other states distinguish reported validation, awaiting validation, source failures/retries/uncertainty and unavailable receipts. Evidence attached to a previous definition version is labeled `previous-version-evidence`, retaining its original version rather than validating the new version by implication. History exposes both the link time and the original receipt’s execution times. Missing original receipts remain visible as unavailable rather than disappearing or becoming a success.

## Storage, concurrency and privacy

Implementation reuses `user-intelligence-heartbeat/{uid}.json` in the existing private archive, with an optional `cognitiveRegistry` section. There is no new database, security rule, credential or provider connection.

- Code supplies the nine version-1 definitions without writing on reads. First edit/link preserves the initial contract snapshot in account-owned revisions.
- Metadata changes create immutable definition snapshots. Contract, method and evidence-policy fields are code-owned and cannot be modified through the metadata API.
- The existing request fingerprint ledger makes identical retries replay their saved result. Changed data under the same request ID is rejected.
- Existing R2 ETag transactions atomically preserve registry state, metadata Activity Stream events and idempotency receipts alongside the original jobs/runs/settings.
- Associations point to the original execution receipts in `runs`; history joins them on read. No duplicate provider result, personal source record or competing financial/context record is created.
- New metadata does not become an automatic AI source or generate intelligence work. Stored text is data and rendered as text, never instructions or executable markup.
- Registry data is included in the existing owner-only `get_heartbeat_export`. The normal heartbeat summary omits bulk registry/history data.

Bounds are 50 definition snapshots per operation and 500 evidence links, with the existing archive/operation/event limits also enforced. Capacity errors preserve existing data and require export/explicit expansion; history is never silently trimmed. Unknown registry archive versions fail explicitly pending migration.

The site uses the same authenticated `/api/intelligence-heartbeat` read/write action transport, same-origin write check, linked account identity and authorization boundaries. The Development Graph registers Cognitive Operations beneath Intelligence and references its real MCP actions; the UI Registry exposes the registered route/root component.

## Verification

```sh
npm test
npm run build
npm run validate:site
node scripts/qa/cognitive-server.mjs . 8968
```

The focused test suite covers all nine contracts, no provider/source calls on registry operations, version/idempotency/concurrency behavior, cross-account isolation, immutable original receipts, rejected unsupported references and success claims, sparse history pagination, missing/uncertain receipts, version-specific evidence, reconciliation aggregates, export and actual HTTP/MCP dispatch/discovery. The current suite also checks that only Recall has an installed runner; existing source-version and permission protections remain enforced.

The synthetic browser fixture uses the real UI and authenticated handler with mocked identity/storage. Check search/filter empty states, contracts, evidence/revision history, metadata editing, failed read retention/retry, and mobile layout. It contains no personal records, real credentials or model requests. Publication verification should use the actual private route and live MCP read schemas; do not create fictitious production executions just to populate history.

The installed heartbeat coordinates deterministic technical algorithms and explicit-topic Recall. The Discover adapter uses the existing automatic Radar AI call and publisher. Connect/Compress/Reflect adapters, targeted stale insight reassessment and adaptive presentation remain planned; no new provider, routing system or scheduler was added. Consolidation is always deferred for owner confirmation.

Execution history now shows original results and distinguishes native retrieval/algorithm/publication checks, provider-reported assertions and unknown provenance. Execution status and source coverage remain separate; see [Cognitive execution history](cognitive-history.md) for read-only evidence, display limits and retry/account lifecycle behavior.

Recall and metadata mutation cleanup are also scoped to the submitting UI epoch, so a reply from before account lock cannot unlock a newer pending request. See [Cognitive mutation cleanup](cognitive-mutation-lifecycle.md) for the tested scope and synthetic browser fixture.
