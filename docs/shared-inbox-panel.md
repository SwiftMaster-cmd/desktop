# Context review panel

Living Context → Context records → Shared Inbox offers an explicitly opened, read-only overview of existing Living Context, Foundations and Intelligence/Radar review states. It uses `get_shared_inbox` through an authenticated GET adapter on the existing `/api/context` route. The original federation, source ownership, filter validation, snapshot cursors and source records remain authoritative. POST does not expose this read action as a mutation.

Module, reason, literal text and optional deterministic topic focus are applied before limits. Cards preserve original references, versions, uncertainty, locks, source provenance and stored freshness dates. Listing a review does not verify its dependencies or confirm an interpretation. Returned actions and URLs are never executed; use the original module for a full record or correction.

Failed reads retain explicitly labeled previous results. Partial/unavailable coverage never means an empty queue and never advances a continuation checkpoint; retry uses the same cursor. Snapshot conflicts require an explicit Refresh restart. Query, request, page and account guards suppress obsolete results and cleanup. Account lock clears records, filters and checkpoints. There is no automatic polling, AI call, source write, approval, deferral, task or notification.

`websiteReviewPanel` describes this contextual overview. Standalone Inbox UI, persistent proposed-action storage and review workflow remain unavailable, and their capability flags stay false. Synthetic real-handler/controller tests and `scripts/qa/shared-inbox-server.mjs CHECKOUT PORT` cover filtering, pagination, coverage/retry and literal text without personal records or provider calls. The broader Shared Inbox parent and Together Chat remain partial.
