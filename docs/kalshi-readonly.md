# Kalshi account reader and guarded trading

The private owner page is `/local/kalshi`. The HTTP routes and `kalshi-read` aggregate the owner's account data only. Orders exist only in the guarded `kalshi` CLI (see **Guarded trading** below); nothing here moves money, manages keys or gives members/guests a Kalshi tool.

## Connect privately

Desktop owns this connection; the same owner-authorized services are available to Claude, Codex and owner Local AI within their respective tools and permissions. It is not tied to one assistant. A provider key with `read` permission is required. The owner controls its provider permissions: an existing `read` + `write` key is accepted, and its permissions are displayed accurately. This reader never uses the write permission or changes the key. A provider-enforced read-only key is also supported.

The connection verifies the current key's returned scopes through a signed GET of `/api_keys`. Missing, unknown or unreadable permissions fail closed. Kalshi defaults an omitted scope list to both `read` and `write`, so the application does not describe an unrestricted key as provider read-only.

The owner enters the key ID and private PEM in the private connection form, never chat, a URL or command-line arguments. The backend supports RSA-PSS/SHA-256 and Ed25519 according to the parsed key type. Private connection files are separate for live and demo. The setup checks read permission and account access before storing credentials, uses version checks and retains an existing connection if replacement verification fails. Existing provider authorization and owner access checks remain in force.

Live requests use `https://external-api.kalshi.com/trade-api/v2`; demo requests use `https://external-api.demo.kalshi.co/trade-api/v2`. They never fall back to one another. Outbound redirects and non-allowlisted account operations are rejected before a request is sent. Only GET is signed; no generic signed-request proxy is exposed.

## Owner access

```sh
kalshi-read status --mode=live
kalshi-read account --mode=live
kalshi-read positions --mode=demo
kalshi-read history --mode=live
```

The normal owner Claude and Codex chats can read these same local services. Owner Local AI receives `kalshi_status` and `kalshi_account`, which call the owner-only JSON read routes. Members do not inherit the account connection through their paper-book tools. The service catalog is documentation, not proof that private credentials or provider access are available.

Local endpoints:

- `GET /local/kalshi/api/status?mode=live|demo`: private connection readiness and verified permissions.
- `GET /local/kalshi/api/snapshot?mode=live|demo`: account balance, positions and bounded recent activity.
- `POST /local/kalshi/api/setup`: local private credential storage only; it never performs a broker write.

## Account interpretation

Every read includes observation/coverage information. Missing and failed readings remain unavailable, never a fabricated zero. Results are a bounded view of the current API data set, not a complete lifetime history; archived activity may be absent. Partial pagination and endpoint failures remain explicit.

Dollar strings and legacy integer-cent fields retain their documented units. Position exposure is cost basis, not necessarily current market value; reported realized P/L can exclude fees. Funding, gross payouts, returning principal and transfers are not automatically called profit. This reader does not calculate a guaranteed return or recommend wagers.

Primary references: [API environments](https://docs.kalshi.com/getting_started/api_environments), [API keys and read-only scopes](https://docs.kalshi.com/getting_started/api_keys), [authentication](https://docs.kalshi.com/getting_started/quick_start_authenticated_requests), [balance](https://docs.kalshi.com/api-reference/portfolio/get-balance), [positions](https://docs.kalshi.com/api-reference/portfolio/get-positions).

## Guarded trading

`~/.local/bin/kalshi` (code `local-host/kalshi/trade-cli.mjs`, guard `trade.mjs`, signer `writer.mjs`) uses Kalshi's V2 order endpoints: `POST /portfolio/events/orders` and `DELETE /portfolio/events/orders/{id}` (the legacy `/portfolio/orders` writes return 410). V2 quotes everything on the YES side: buying NO at q is sent as `side:"ask"` at `1-q`.

```sh
kalshi market TICKER
kalshi buy TICKER yes|no COUNT PRICE            # preview only
kalshi buy TICKER yes|no COUNT PRICE --confirm  # send (immediate-or-cancel limit order)
kalshi sell TICKER yes|no COUNT PRICE --owner --confirm   # reduce-only, IOC
kalshi cancel ORDER_ID TICKER
kalshi rules | stop | resume
```

The guard blocks an order unless all of these pass: rules `approved:true`; no stop file; rules mode matches; market `active` and binary; price on the market's `price_ranges` grid; worst-case cost (contracts × price + estimated fee at `feeRate`) within per-order, Chicago-day and Monday-week caps; cash ≥ worst-case cost; not buying the opposite side of a held position (that would close it instead); sells only with `--owner`, reduce-only, at most what is held; resting (`--rest`, good-till-canceled) orders only with `--owner`. Accepted and uncertain orders are logged to `~/.local/state/kalshi-bot/trades.jsonl` and count toward caps (filled cost for IOC, full reserved cost for resting). A network failure after sending is reported as uncertain: check open orders before retrying. The fee is an estimate; Kalshi's reported fees are used once filled.

Rules (`~/.local/share/kalshi-bot/rules.json`) ship with `approved:false`. Only the owner approves or changes caps.

## Live watch (Local AI presence)

`local-host/kalshi/live.mjs` runs inside the Desktop service. While anything is in play (positions, resting orders, an order in the last 2 hours, or a market watched with `kalshi_watch`) it polls every 3 s: orders, positions, fills, all relevant markets in one `GET /markets?tickers=` call, and balance at most every 15 s (balance has its own 1/s bucket). When nothing is in play it does two cheap reads a minute. On 429 it backs off from 10 s to 60 s.

Changes become events. High (fills, close within 15 min, market closed/settled) are pushed to the owner's phone immediately as plain text. High and medium (cancels, closed positions, moves of 5¢ or more against a held side) wake the owner's Local AI (qwen3.5:4b, 4k context). The wake is a single headless turn in a "Kalshi live" chat, with a prompt under ~1.2k tokens, read-only tools (`kalshi_live/market/rules/stop`), at most 3 rounds and 160 output tokens. Only one run happens at a time; events are coalesced, at least 45 s apart, at most 30 per hour, and the turn is deferred while the owner is chatting. Wakes never place, sell or cancel orders. The ≤900-character digest (`DATA_DIR/kalshi-live.json`) is also added to the owner's normal Local AI chats while it is fresh, so the model already knows the state without a tool call.
