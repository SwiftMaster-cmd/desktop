# Saved revisions from Shared Inbox

Read saved revisions is a separate read-only dialog beside Read original record. It maps canonical source identities to existing authenticated Context/Intelligence history GETs (10 revisions and the exact numeric next cursor) or Foundations /id/history. Foundations already returns its saved history without pagination; this viewer keeps a sanitized copy of that response in memory and displays 10 at a time locally. Restart fetches again. This does not add server snapshot pagination.

All saved wording, knowledge/review states, locks, source metadata and known deletion revisions are labeled historical, not current confirmations. The unchanged current-only reader remains separate. Both reuse the same known-field projection, which omits unknown/import payload properties and renders strings literally; returned action definitions and links are never executed.

Numeric history pages are live: edits may shift later offsets. Identical saved versions are deduplicated; conflicting saved content, invalid identities/versions or invalid/nonadvancing cursors fail without advancing the checkpoint. A later-page failure leaves previous revisions visible and offers an explicit same-page retry or restart. Empty/unavailable history is not proof that there were no earlier changes.

No history read, polling, source write, restore, review decision, AI call or notification happens automatically. Close, new selection, filter/refresh, page leave and account lock clear the viewer and its private cache/cursors; late results/errors cannot repopulate or unlock a newer viewer. The separate savedRevisionReader capability describes this UI. CurrentSourceReader remains current-only; full persistent Inbox/edit/review workflow remains unfinished.

Synthetic tests use the actual viewer and original authenticated source handlers with immutable in-memory records. scripts/qa/shared-inbox-server.mjs CHECKOUT PORT --revisions seeds 23 known revisions per source and can fail a history delivery without changing source data. No production personal records or model calls are used for verification.
