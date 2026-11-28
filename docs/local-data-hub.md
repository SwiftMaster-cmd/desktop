# Laptop data hub

The Linux laptop is a local source host. It runs approved adapters, exposes a loopback control API, and publishes account-owned source reports to Firebase. Desktop and ChatGPT read the saved reports without needing a direct connection to the laptop. The existing hierarchy, iCloud setup and AI/engineering schedules are unchanged.

## Implemented sources

| Source | Local transport | Saved authority | Cadence while running |
| --- | --- | --- | --- |
| Laptop system | Reused aggregate Linux collector | `user-connections/{uid}/hub` | About 20 seconds |
| OnePay | Existing native Codex MCP, five fixed read-only tools | Existing `user-finances/{uid}/onepay` | About 15 minutes; refresh requests checked about every 20 seconds |

The hub copies no OnePay credentials or financial snapshots into its own health archive. The source catalogue at `src/connection-sources.json` declares approved adapters. A new provider requires an explicit adapter, validation, authorization and tests; there is no endpoint for arbitrary commands, tools or URLs. The currently registered adapters are System and OnePay. iCloud remains its existing website connection; Gmail, Calendar and additional local adapters are not silently enabled.

OnePay authorization can expire. A successful hub receipt is not a successful finance retrieval. Each source separately shows last successful data, staleness, provider failure and pending refresh. Existing good snapshots survive failed reads. Financial writes and Site AI sharing are excluded.

## Local operation

Enroll once, using the intended already linked Desktop/Firebase account:

```bash
python3 agents/data-hub/hub.py --setup --codex /home/misha/.local/bin/codex --config /absolute/work/data-hub-runtime/enrollment.json
python3 agents/data-hub/install.py --config /absolute/work/data-hub-runtime/enrollment.json
```

The enrollment contains only non-secret account hashes, device identity, port, native CLI path and local pause state. It is private on disk; native Codex retains its own OAuth credentials. Changed account bindings stop publication. Another device cannot silently replace the enrolled hub. Retain the enrollment file when reinstalling; setup refuses to overwrite it.

Open **http://127.0.0.1:41820 on this Linux laptop**. Refresh, pause/resume or select Reconnect OnePay privately. The latter starts the native CLI's existing read-only login in the laptop browser, with its callback server alive for up to five minutes. Complete sign-in privately. No password/code/callback URL is entered in this panel or sent to Firebase. Native login completion is followed by a real source check; it alone never establishes financial sync success.

The local HTTP API exposes metadata and aggregate system metrics only:

- `GET /api/status`: catalogue, last cloud acknowledgement, source health, aggregate metrics and process-local CSRF nonce. No financial values, account binding, credentials or provider error bodies.
- `POST /api/control`: fixed `action` (`refresh`, `pause`, `resume`, `authorize`) and optional `providerId`. Requires the exact loopback Host/Origin and `X-Hub-CSRF` nonce.

Only `127.0.0.1` is bound. Cross-origin requests and DNS rebinding Hosts are rejected, no CORS is enabled and CSP blocks framing. Other processes owned by the same Linux user are part of the local trust boundary. There is no public tunnel or unauthenticated finance API. Phones use the authenticated Site, not their own localhost.

```bash
systemctl --user status bossmans-data-hub
systemctl --user restart bossmans-data-hub
systemctl --user stop bossmans-data-hub
# Disable future starts, retaining enrollment and all saved data:
systemctl --user disable --now bossmans-data-hub
```

The laptop, its user session and native Codex login must be available. No root changes, login lingering or firewall changes are installed. Pausing stops future source reads; an in-flight read may finish. The existing `bossmans-desktop-reporter` service/config is preserved. Until a first Firebase system snapshot exists, the Site labels its existing reporter as a legacy source; a failed Firebase read is never silently presented as current hub data.

## Desktop and MCP

Connections displays host/source health, freshness and queued refreshes; Finances continues to display canonical OnePay snapshots. Five live schemas are advertised through `get_capabilities` and `get_schema`:

- `get_data_hub_status` (optionally includes the aggregate system snapshot)
- `list_connection_sources`
- `get_connection_source_snapshot`
- `request_connection_source_refresh`
- `publish_data_hub_report` (bounded host intake, not arbitrary provider data)

The publisher uses native MCP app-server transport without model turns. A separate OnePay reader prevents slow provider startup from blocking live metrics. The publisher disables OnePay only for its own ephemeral transport; saved MCP configuration is unchanged. OnePay's existing read-only tool metadata checks, bounded transactions, account/pause/version rechecks and safe payload validation remain in force.

Firebase uses authenticated `user-connections/{uid}/hub`, ETag compare-and-set, sequential versions, stable mutation IDs and fixed account/device bindings. Reports and source acknowledgements update atomically. A newer concurrent refresh request is not cleared by an earlier attempt. Same-key retries return the original receipt; conflicting versions require a fresh read. Histories retain 60 aggregate samples, 64 host receipts and 256 recent idempotency fingerprints. The hub is a current bounded snapshot, not an unbounded event log. High-frequency reports do not flood the intelligence Activity Stream or initiate AI work. User refresh actions remain ordinary connector events.

## Validation

Run `npm test`, `npm run build`, `npm run validate:site`. `test/data-hub.test.mjs` includes Python tests for account binding, retry keys, pause persistence, single-flight controls and local HTTP security. `test/database-rules.test.mjs` must also run against the loopback Database emulator to check real account isolation and rule validation. The synthetic browser fixture is `scripts/qa/data-hub-server.mjs`; it exercises refresh feedback, offline health and explicit Firebase failure at desktop/390px mobile size. After publication, enroll/start the real service and verify an actual Linux metrics report through Firebase, MCP and Connections. Record the actual OnePay authorization outcome separately; unavailable never means an empty account.
