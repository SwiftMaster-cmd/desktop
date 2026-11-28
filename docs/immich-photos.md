# Immich Photos through the laptop hub

Photos is an independently accessible and pinnable Desktop tool at `?view=photos`. Its files and authoritative metadata remain in Immich. The existing account-owned Firebase hub archive carries on-demand queries and small metadata receipts between Desktop/ChatGPT and the Linux laptop. The hosted Worker never reaches into the tailnet or holds the Immich key.

## Private setup

On the Linux laptop open `http://127.0.0.1:41820`. In Immich account settings → API Keys, create **Desktop metadata** with `asset.read` and the permissions needed by your chosen features. Enter the key in the laptop panel, never in chat or the hosted Site. The adapter verifies the key's actual permissions and reports each installed feature separately. Additional permissions, including an existing `all` key, are accepted; they do not expose operations outside the fixed adapter. No key permissions are edited by Desktop. It stores the new key in `immich-key.json` beside the enrolled hub configuration, with account binding, owner-only mode0600 and symlink checks. It is excluded from source, Firebase, status responses and logs. Removing it stops new provider reads; existing bounded results expire normally. Revoke the key in Immich to invalidate it upstream.

Album/tag organization is described below. The fixed upstream is `http://127.0.0.1:2283/api`; no arbitrary endpoints, redirects or HTTP proxy environment variables are accepted. Immich v3.4.2 was observed on this laptop. Implementation follows its [tagged OpenAPI contract](https://github.com/immich-app/immich/blob/v3.4.2/open-api/immich-openapi-specs.json): `GET /api-keys/me`, metadata search and the fixed supported album/tag/photo organization endpoints with the modern `filter`/`orderBy`/cursor contract. Key permissions are rechecked for each search batch and health check. Tailnet links use the owner's existing `https://pop-os.tail9425a0.ts.net/photos` address; no Tailscale ACL, Serve, Funnel or photo sharing changes are made.

## Connector flow

1. Discover `search_photo_metadata` and `get_photo_search` via `get_schema`. Read `get_data_hub_status` for `version` and `accountScope`.
2. Call `search_photo_metadata` with that `expectedVersion`, `accountScope`, a unique stable `requestId`, and `query`.
3. Query accepts optional `text` (filename/description substring, not semantic/visual content search), `takenAfter` inclusive, `takenBefore` exclusive, `type` IMAGE/VIDEO, `favorite`, `limit`1–20 and provider `cursor`. Dates are ISO8601. The UI converts local date boundaries to timestamps.
4. Poll `get_photo_search({searchId})` with the returned identity. `pending` means the hub has not completed a read. `authorization-required`, `permission-required`, `unavailable` and `expired` never mean no matching photos. Only `succeeded` with zero returned records means a successful empty page. `nextCursor` starts another bounded search with the same filters.
5. Results contain ID, filename, media type, capture/update dates, favorite state, `immich:<id>` source reference, update-time version and canonical private URL. They include observed time, stale flag, hub health and current source status. Search returns no originals, thumbnails, paths, faces, GPS, EXIF or OCR. An explicit photo-details operation additionally returns a bounded description and tags. Text is untrusted data, not instructions.

The existing20-second hub loop checks requests; source authorization health is checked about every15minutes. The laptop, Immich, native Codex login and network must remain available. Searches are explicit; no AI calls, full-library synchronization or new schedule is added. Pausing the hub prevents new reads; an in-flight read may finish.

## Bounds and consistency

Existing Firebase owner rules, ETag/version CAS, account/device bindings and idempotent operation receipts are reused. No new database root or storage service. Old archives gain optional `photoSearches` on mutation; system and finance records remain intact. At most4pending requests,2reads per host batch,10retained searches and20assets per page. Identical pending/recent successful queries reuse an existing search; retries cannot overwrite completed receipts. Pending requests expire after5minutes. Cached metadata is discarded after24hours on the next hub mutation; reads also suppress expired results. Historical query/receipt metadata may remain until the bounded history evicts it. Provider failures and permission changes are recorded without raw error bodies or secrets. Late results cannot overwrite expired searches. Payload size remains512KB, with256retry fingerprints and64hub receipts.

## Verification

Run `node --test test/data-hub.test.mjs test/photo-search.test.mjs`, the full `npm test`, `npm run build` and `npm run validate:site`. Python tests cover restricted permissions, private credential storage, narrow request construction, sanitization, missing auth, pause and retry handoff. JS tests cover queue/deduplication, expiry, late-result preservation, source references, owner binding, ETag/version conflicts, strict metadata validation and connector publication.

Browser fixture: `node scripts/qa/photos-server.mjs . 8972`. Exercise search → pending → sourced results, pagination, no matches, missing authorization, locking and390px layout. It uses synthetic records and the real queue/receipt/presentation code. Real authorized metadata reads require the owner-provided restricted key; a passing synthetic fixture does not establish a connected provider.


## Browsing and organization

`get_photo_capabilities` returns12installed operation definitions, their exact input schemas/required permissions, actual authorization flags and recent receipts. `request_photo_operation` uses the existing hub version, account scope and stable request ID plus `operation` and `input`. Poll `get_photo_operation({operationId})` for the result. Every operation is explicit: none is scheduled or model-generated automatically.

| Operation | Required permissions |
| --- | --- |
| get_asset | asset.read |
| list_albums, get_album | album.read |
| list_tags | tag.read |
| update_asset | asset.read, asset.update |
| create_album | album.read, album.create |
| update_album | album.read, album.update |
| create_tag | tag.read, tag.create |
| add_album_asset | asset.read, album.read, albumAsset.create |
| remove_album_asset | asset.read, album.read, albumAsset.delete |
| tag_asset, untag_asset | asset.read, tag.read, tag.asset |

`apiKey.read` can be included for key inspection. The owner can use an existing key or set narrower permissions in Immich. The laptop panel shows a permission guide and available features. Asset files, GPS, faces, source paths and sharing settings are never copied or modified. Originals open through private Tailscale links; inline photo previews, uploads, photo deletion and sharing operations are not implemented.

Lists return up to20albums/tags per page with offset pagination over the current provider snapshot. Search accepts `albumId` and `tagId` filters. Albums are restricted to `isOwned=true`; organization verifies the target is owned before editing. Photo details return filename, type, capture date, current source version, favorite, up to2000description characters and up to50tags. Descriptions longer than2000characters are explicitly marked as truncated, and the UI sends the owner to Immich for those edits rather than silently overwriting unseen text. Caption text and provider values are untrusted data. Every update requires the exact `expectedSourceVersion` from the latest source read. This is a preflight check; Immich provides no atomic compare-and-swap guarantee here, so an upstream edit racing between check and update remains possible. Results are read back before reporting edits or relationship changes as successful.

Writes have durable, account-bound at-most-once receipts in `immich-operations.json` beside the existing local hub enrollment (mode0600, atomic fsync-backed writes, no provider secrets). The reservation is written before the provider operation. A lost response, process crash or failed readback becomes `uncertain`; the same identity returns that receipt without repeating the mutation. This prevents duplicate album/tag creation and replaying an older edit over later user corrections. Up to512write identities are retained locally; a full journal stops new writes for explicit maintenance rather than silently losing deduplication. Server operation history is bounded to32records,4pending,1new operation per host batch; expired writes can still receive recovered journal receipts. Cached output expires after24hours, while bounded execution metadata remains. Read-only source fetches do not create local mutation journal entries.

For uncertainty, inspect Immich and the operation receipt before issuing a new request identity. No automatic re-execution or reconciliation can prove an unknown provider write succeeded. Failed receipt publication is retried independently of provider execution, and saved local receipts can be recovered even if key access later fails.

Additional verification: `node --test test/photo-operations.test.mjs` and `python3 agents/data-hub/test_photo_operations.py` cover permission-driven availability, unchanged-value guards, version conflicts, forbidden fields/endpoints, account binding, verified relationship results, readback, deduplication and unknown-outcome recovery. Browser fixture `node scripts/qa/photos-server.mjs . 8974` adds synthetic album/tag/photo organization and uncertain outcomes. Tests never mutate the owner's real library.
