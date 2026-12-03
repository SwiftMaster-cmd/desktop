# Conversation source retrieval and operation receipts

Use the existing authenticated `get_life_timeline` action through `manage_desktop` or the website's `/api/context` API. Storage remains the original account-owned Living Context archive: records, immutable revisions and existing idempotency receipts. This adds no store, endpoint, model invocation or source mutation.

Optional filters combine before pagination:

```json
{
  "action": "get_life_timeline",
  "arguments": {
    "sourceReference": "conversation:example",
    "observedFrom": "2026-11-27T00:00:00Z",
    "observedUntil": "2026-11-28T00:00:00Z",
    "limit": 30
  }
}
```

`sourceReference` is an exact match after surrounding whitespace is removed. Dates compare the current record's `source.observedAt`, inclusively and with timezones normalized. They do not use occurrence, target, creation or update dates as substitutes. Unknown/invalid observation dates do not match date filters. Existing timeframe, record-type, category, text and archive filters still apply. Unfiltered responses and Timeline ordering remain unchanged; the category option also documents the existing website filter.

To inspect an earlier capture/import request, use the original idempotency key:

```json
{
  "action": "get_life_timeline",
  "arguments": {"operationRequestId": "capture-source-example-001", "limit": 30}
}
```

The response adds `operationReceipt`, while `records` contains only the operation's currently available records matching the other filters. Receipt metadata covers every committed result (at most 20), with its operation index, even if some records are now archived, filtered, missing or malformed. It separates committed versions and available revision provenance from current versions, state and locks; existing read/history actions support drilldown. If a valid batch changed the same record more than once, receipt results preserve each committed version while current Timeline records are deduplicated. Receipt fingerprints, excerpts, content and arbitrary receipt fields are not projected into receipt metadata. Normal Timeline `records` retain their existing full-record contract.

`recorded` means an existing request receipt was found. Legacy receipts do not retain the action name, so `originatingAction` is explicitly unknown: the lookup cannot certify that a request was a conversation rather than another context mutation. A receipt does not prove that current content is unchanged or that all historical content remains available after user deletion. Missing history stays unavailable; no replacement timestamps are invented.

`not-found` returns no operation records and does not fall back to unrelated Timeline entries. It does not prove failure. Retry only with the original payload and idempotency key. Malformed receipts return an actionable error; source authorization/read failures remain failures rather than an empty successful result. Options, IDs and pagination are validated before private archive reads.

Continue the existing numeric cursor with the same filters. Pagination reads live records, not a fixed snapshot: concurrent source edits can change later pages. This component does not implement capture preview, new capture writes, approval or continuous conversation delivery. Existing capture validation, provenance, review separation, atomicity and retry behavior remain authoritative.

The Timeline website now offers **Source, observation & receipt filters** for an exact current source reference and inclusive observation times. Date inputs use the browser's local time and are converted to explicit ISO instants; they do not filter event occurrence, creation, update or future target dates. Unknown observation times do not match a date range. Apply changes explicitly; Clear removes source, date and request-ID filters. Load more retains the applied scope. Other search/category/timeframe controls still combine with it. Review and change feeds hide these Timeline-only controls. Source, date and receipt fields reset on account lock, and newer list requests supersede earlier results/errors. An optional **Original operation request ID** looks up the existing receipt through the same read action. A bounded read-only panel separates committed identities, versions and available revision-source metadata from current corrections, locks, archived or missing records. Duplicate results retain their operation order. The original operation type remains unknown; a missing receipt does not prove failure or authorize a new retry. Only validated current-record identities can open the existing record reader. New queries, other feeds and account lock clear receipt evidence. No capture write flow is added.

Tests use synthetic conversations and corrected/missing records, including real website/MCP dispatch, to verify source/date matching before limits, receipt/revision traceability, legacy Timeline behavior, invalid-input guards, account isolation and zero retrieval writes. Live release checks inspect schemas/capabilities and malformed-input guards without reading personal production records.
