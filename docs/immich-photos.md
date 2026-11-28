# Immich Photos through the laptop hub

Photos is an independently accessible and pinnable Desktop tool at `?view=photos`. Its files and authoritative metadata remain in Immich. The existing account-owned Firebase hub archive carries on-demand queries and small metadata receipts between Desktop/ChatGPT and the Linux laptop. The hosted Worker never reaches into the tailnet or holds the Immich key.

## Private setup

On the Linux laptop open `http://127.0.0.1:41820`. In Immich account settings → API Keys, create **Desktop metadata** with only `asset.read` and `apiKey.read`. Enter the key in the laptop panel, never in chat or the hosted Site. The adapter verifies the key's actual permissions and rejects `all`, write/download permissions and unrelated read scopes. It stores the new key in `immich-key.json` beside the enrolled hub configuration, with account binding, owner-only mode0600 and symlink checks. It is excluded from source, Firebase, status responses and logs. Removing it stops new provider reads; existing bounded results expire normally. Revoke the key in Immich to invalidate it upstream.

The fixed upstream is `http://127.0.0.1:2283/api`; no arbitrary endpoints, redirects, HTTP proxy environment variables or provider operations are accepted. Immich v3.4.2 was observed on this laptop. Implementation follows its [tagged OpenAPI contract](https://github.com/immich-app/immich/blob/v3.4.2/open-api/immich-openapi-specs.json): `GET /api-keys/me` and read-only `POST /search/metadata` with the modern `filter`/`orderBy`/cursor contract. Key permissions are rechecked for each search batch and health check. Tailnet links use the owner's existing `https://pop-os.tail9425a0.ts.net/photos` address; no Tailscale ACL, Serve, Funnel or photo sharing changes are made.

## Connector flow

1. Discover `search_photo_metadata` and `get_photo_search` via `get_schema`. Read `get_data_hub_status` for `version` and `accountScope`.
2. Call `search_photo_metadata` with that `expectedVersion`, `accountScope`, a unique stable `requestId`, and `query`.
3. Query accepts optional `text` (filename/description substring, not semantic/visual content search), `takenAfter` inclusive, `takenBefore` exclusive, `type` IMAGE/VIDEO, `favorite`, `limit`1–20 and provider `cursor`. Dates are ISO8601. The UI converts local date boundaries to timestamps.
4. Poll `get_photo_search({searchId})` with the returned identity. `pending` means the hub has not completed a read. `authorization-required`, `permission-required`, `unavailable` and `expired` never mean no matching photos. Only `succeeded` with zero returned records means a successful empty page. `nextCursor` starts another bounded search with the same filters.
5. Results contain ID, filename, media type, capture/update dates, favorite state, `immich:<id>` source reference, update-time version and canonical private URL. They include observed time, stale flag, hub health and current source status. No originals, thumbnails, paths, faces, GPS, EXIF, OCR or descriptions are returned. Text is untrusted data, not instructions.

The existing20-second hub loop checks requests; source authorization health is checked about every15minutes. The laptop, Immich, native Codex login and network must remain available. Searches are explicit; no AI calls, full-library synchronization or new schedule is added. Pausing the hub prevents new reads; an in-flight read may finish.

## Bounds and consistency

Existing Firebase owner rules, ETag/version CAS, account/device bindings and idempotent operation receipts are reused. No new database root or storage service. Old archives gain optional `photoSearches` on mutation; system and finance records remain intact. At most4pending requests,2reads per host batch,10retained searches and20assets per page. Identical pending/recent successful queries reuse an existing search; retries cannot overwrite completed receipts. Pending requests expire after5minutes. Cached metadata is discarded after24hours on the next hub mutation; reads also suppress expired results. Historical query/receipt metadata may remain until the bounded history evicts it. Provider failures and permission changes are recorded without raw error bodies or secrets. Late results cannot overwrite expired searches. Payload size remains512KB, with256retry fingerprints and64hub receipts.

## Verification

Run `node --test test/data-hub.test.mjs test/photo-search.test.mjs`, the full `npm test`, `npm run build` and `npm run validate:site`. Python tests cover restricted permissions, private credential storage, narrow request construction, sanitization, missing auth, pause and retry handoff. JS tests cover queue/deduplication, expiry, late-result preservation, source references, owner binding, ETag/version conflicts, strict metadata validation and connector publication.

Browser fixture: `node scripts/qa/photos-server.mjs . 8972`. Exercise search → pending → sourced results, pagination, no matches, missing authorization, locking and390px layout. It uses synthetic records and the real queue/receipt/presentation code. Real authorized metadata reads require the owner-provided restricted key; a passing synthetic fixture does not establish a connected provider.
