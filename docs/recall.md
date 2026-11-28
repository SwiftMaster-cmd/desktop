# Recall cognitive operation

Recall is the only executable Cognitive Operation Registry entry. It is a manually invoked algorithm, using the existing authenticated `get_context` briefing and module adapters. The other eight operations remain registered contracts without runners. There are no model calls, embeddings, new providers, storage roots, schedules, source edits or automatic tasks in this implementation.

## Desktop and MCP

In **Tools → Cognitive Operations → Recall**, enter a topic and select **Recall saved knowledge**. The result shows relevant records first; expand a record to inspect its excerpt, exact `module:id` identity, source version, update/review dates and matching evidence. It preserves needs-review, disputed/expired exclusions and uncertainty. An empty result is different from an unavailable source. The History tab links the original intelligence receipts. Source age and lexical relevance never establish factual truth.

Connector sequence:

1. Read `get_cognitive_operation` with `operationId: "recall"` and discover `run_cognitive_recall` through `get_schema`.
2. Call `run_cognitive_recall` with `query`, the definition's `expectedVersion`, a stable `requestId` (20–60 letters, digits, underscores or hyphens), and optional `limit` (1–100, default30). Queries support up to2000 characters and need a meaningful search term.
3. Use returned `records`, `sourceVersions`, `coverage`, `unavailableSources`, `asOf`, `status`, `hasMore` and `receiptId`. Read a full source record and its current version before editing it.
4. Inspect `get_cognitive_operation_history` or `get_intelligence_execution_receipts` for the actual execution evidence.

`get_context` remains a read-only briefing. Its optional `focus` now uses the same retrieval path; focused calls return a global ranked `records` list as well as the existing sections. Only `run_cognitive_recall` records an explicit Recall execution. General, unfocused briefings retain priority/time ordering and historical-comparison sections.

## Retrieval behavior

Recall reuses saved Living Context, Foundations, notes, contacts/Harvest, calendar and reminders. It does not call live provider APIs or retrieve historical ChatGPT conversations. Eligibility and topic ordering precede each source's100-record result window, so newer unrelated items cannot hide an older relevant saved record. The original source adapters still read their bounded archives; this is not a new full-text/vector index and does not provide arbitrary semantic understanding.

Matching uses normalized Unicode words, simple plural handling, human-content field weights, phrase matches and a small explicit vocabulary (for example routine/ritual and grooming/shaving). Topic relevance sorts before general priority/calendar urgency. Qualifier matches such as routine or preference cannot qualify a record without a matching subject term when the query supplies one. Zero-match material does not fill focused results. Canonical contact/Harvest aliases are deduplicated. Record IDs, versions and timestamps do not count as topic evidence. Each match explains its terms, related concepts, fields and rank; no probability or personal-value score is invented.

Summary extraction selects the first nonempty meaningful text field. An empty current interpretation can no longer mask a Foundation's original wording. Archived, retired, disputed and explicitly expired current records are excluded; current corrections and locks are read without modification. Past Living Context remains labeled historical. Review dates, record age, confirmation metadata and uncertain/inferred knowledge remain distinct.

## Execution and retry evidence

Execution uses the existing account-owned intelligence heartbeat archive, its ETag transactions, receipt list, event stream and registry links. It does not add a second execution store. One request reserves a short request-scoped lease before retrieval, then atomically commits one original receipt and one registry association. A duplicate in-flight request is rejected; an expired read-only attempt can recover with the same stable identity. Changed arguments cannot reuse a request ID.

Receipts contain the actual definition version, method, start/end/duration, returned source identities/versions, source coverage, result count and completion/partial/failure status. They do not contain copied source excerpts or invented model/token costs. Only source descriptors, relevance and freshness are cached for retry traceability. A same-key replay reuses the original receipt and re-reads content only when its source version still matches; changed, missing, unversioned or unavailable sources are explicit. A new Recall needs a new request ID. The Desktop form generates a new ID after a successful execution and retains it after an ambiguous error.

Native links say **server-checked retrieval contract**. This verifies returned identities and output shape, not the truth or personal meaning of the source content. No-match and all-source-failure attempts still have honest execution history. Automatic intelligence pause, API budget, source-sharing configuration, other jobs and engineering policy remain unchanged.

## Validation

`test/recall.test.mjs` covers grooming routines and product preferences using synthetic records, nonempty wording fallback, relevance before truncation, canonical IDs, exclusions, inference/review/freshness metadata, alias deduplication, actual receipts, unchanged sources/jobs/budgets, idempotency, source-version changes, concurrent requests, no-match/partial/failure coverage, MCP dispatch and website authorization. Existing general briefing, source-version and model-publication tests remain in the full suite. Run `npm test`, `npm run build`, `npm run validate:site`.

Use the synthetic browser fixture with `node scripts/qa/cognitive-server.mjs . 8970 --recall`. Verify topic inputs/results, disclosure, updated execution state/history, empty results and390px mobile layout. Live verification should use bounded owner-authorized topic queries, preserve original records and record actual receipt IDs. Do not put personal source text into Development reports.
