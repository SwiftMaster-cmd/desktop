# OnePay private finance sync

The Linux native Codex MCP client reads OnePay, then calls Desktop’s authenticated `manage_desktop` wrapper to publish a private Firebase snapshot. No model turn, OnePay write tool, OAuth-token copying or Site AI sharing is involved. The website cannot independently call OnePay from its hosting runtime.


## Who renews the sign-in (Dec 27)

OnePay rotates its refresh token, so if two clients renew at once OnePay revokes the sign-in. To prevent that:

- OnePay is **off** in the shared Codex config, so ordinary Codex chats never touch it. Only the data hub's sync client turns it on for its own process (`-c mcp_servers.onepay.enabled=true`, in `scripts/onepay/sync.py` and `agents/data-hub/hub.py`).
- Only one OnePay client runs at a time across processes, using the flock at `~/.codex/mcp-oauth-locks/desktop-onepay.lock` with a 120 s wait. A busy lock raises `busy` instead of racing.
- Back-to-back hub checks within 60 s share one renewal.
- The hub's OnePay-off client never takes the lock, which used to block every sync after sign-in.
- Re-sign-in starts from the hub (`codex -c mcp_servers.onepay.enabled=true mcp login onepay --scopes …`), not from a chat.

Tests: `python3 scripts/onepay/test_single_owner.py`, `test_sync.py`, `test_recovery.py`, `test/onepay*.test.mjs`. Don't add another OnePay client (a Claude MCP sync, a second timer) without routing it through the same lock.

## Setup and operation

Complete native Codex OAuth for the OnePay MCP server with read-only scopes. Retrieve the live `get_onepay_status` schema/status through the linked Desktop connector. Bind to its exact `accountScope`, then run:

```sh
python3 scripts/onepay/sync.py --binding ACCOUNT_SCOPE --force
python3 scripts/onepay/install.py --binding ACCOUNT_SCOPE
```

Run the installer only from the stable main checkout. It creates a separate user systemd timer (`bossmans-onepay-sync.timer`), not a change to the engineering or intelligence automation. Existing service files are never overwritten. The timer checks owner pause and refresh requests every minute; source reads happen every15 minutes or after a refresh request. Linux, the user session, native Codex authentication and network must be available. Do not enable login lingering or broaden permissions silently. Native app-server ephemeral transport contexts never start a model turn or a user-owned chat.

The Finances tool supports status, refresh requests, owner-only pause/resume and expandable source data. ChatGPT uses `get_onepay_status`, `get_onepay_snapshot`, `request_onepay_refresh`, and the fixed Linux publisher `publish_onepay_snapshot`, including through `manage_desktop` after live schema discovery. A refresh request is not an immediate successful read.

## Storage, provenance and limits

Canonical storage is `user-finances/{uid}/onepay`. Default-deny rules permit only that Firebase owner. Writes require expected version plus Firebase ETag, account binding and an idempotency key. The five fixed sources are accounts, default-spending-pocket transactions (30days/50records, no pagination), credit summary, Pay Later summary and work earnings. Missing products can report unavailable. No amounts are aggregated, converted, or labeled dollars unless the provider explicitly supplies units. A sync timestamp is retrieval time; underlying provider latency is unknown.

Failed reads preserve the previous successful source data, digest and retrieval time. All batch attempts get receipts. The archive retains50 recent receipts and512 request fingerprints; an older retry is rejected by its outdated expectedVersion after fingerprint eviction. This is a latest-snapshot view, not a permanent complete financial ledger. Source snapshots are bounded to180KB,500array entries and12levels. The archive is bounded to1.2MB. Credentials and full card/account identifiers are rejected, never silently shared with AI. No provider payload is written to local logs/files. Site account relinking stops the fixed-binding worker before publication. A pause during reads prevents publication and version/ETag checks prevent concurrent overwrites.

To stop locally:

```sh
systemctl --user disable --now bossmans-onepay-sync.timer
```

Read metadata-only logs with `journalctl --user -u bossmans-onepay-sync.service`. A failed native authentication requires private reauthorization through the normal Codex MCP flow. The service will not accept new permission prompts automatically.

## Verification

Run `npm test`, `python3 scripts/onepay/test_sync.py`, the Firebase Database emulator suite, `npm run build`, and `npm run validate:site`. `scripts/qa/onepay-server.mjs` serves a synthetic-only fixture using the real UI module. Verify mobile expand/collapse, refresh requested and pause/resume before publishing. Publish owner-scoped Firebase rules before the first real sync. Verify the native site publication receipt and then an actual MCP publication/read-back; do not confuse code status with provider connectivity.

## Auto re-sign-in (Dec 28)

`scripts/onepay/auto-relogin.mjs` runs every 10 min (`onepay-auto-relogin.timer`). If the hub's last OnePay sync failed, it starts the hub's own login (it opens in the agent browser through the hub's `BROWSER` drop-in), signs in by email with the code from Gmail and the passcode in `~/Vault/onepay.env`, picks **View-only**, and connects. At most once every 2 h. The code, passcode and callback URL are never logged. The hub keeps one long-lived OnePay client, so rotated tokens aren't lost between syncs.
