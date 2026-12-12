# Webull trading platform

The Webull adapter uses the documented US Trading API with signed HMAC-SHA256 requests. Production (`api.webull.com`) and sandbox (`api.sandbox.webull.com`) use separate credential files and state. No keys, broker connection or real fills were available when the adapter was prepared. Simulated tests cannot establish live provider authorization.

Private page: `/local/webull`. Owner-only access and same-origin checks protect connection setup, read-only reports and exports. It does not expose an order execution endpoint or enable trading. Enter application credentials in this private form, never in chat. Webull may require approval in its own app; the form supports the documented token flow. Select the intended authorized account after connection.

## Files and commands

`~/Vault/webull-live.json` and `~/Vault/webull-paper.json` are owner-only private credentials; keys remain entirely inside the backend. Each has an explicit mode, appKey, appSecret, accountId, optional accessToken and monotonic setup version. Key changes discard prior authorization tokens. Runtime rejects redirected, public or foreign-owned credential files.

`~/.local/share/webull-bot/{rules,automation}.json` and their `paper-` variants preserve explicit owner policy. Installation creates missing files only: trading approval false, price automation disabled, automatic selling false, VTI/VOO allowlist, VTI protected from automatic sale, $50/order, $50/day, $100/week. These are preparation limits, not a chosen investment strategy. Existing Alpaca policies and credentials remain separate.

`~/.local/state/webull-bot` holds durable order identities and private reports. Sandbox data lives under `paper/`. `webull-bot stop` sets both stop switches without requiring keys. Resume does not grant approval.

```sh
webull-bot status
webull-bot setup
webull-bot connect
webull-bot report --days=30
webull-bot automation                     # preview by default
webull-bot buy VOO 25 --dry --request-id=review-1
webull-bot sell VOO 1 --dry --request-id=review-2
webull-bot reconcile
webull-bot stop
```

Actual execution additionally needs owner-approved rules, funds, valid keys/account authorization and a clear stop switch. Manual retries must retain the same `--request-id`. Timeout or ambiguous acceptance is reconciled by that client ID; an unknown order blocks fresh submissions. No POST is automatically retried. Automatic orders use stable rule/version/local-date identities and a final configuration check. Automatic core VTI sales remain owner-only.

The engine requires a taxable INDIVIDUAL_CASH account, settled and unreserved USD funds, covered long positions, a valid allowed stock/ETF and fresh bid/ask. It does not borrow, short or trade options. Cash accounts remain subject to settlement and good-faith trading restrictions; changing account type does not create unlimited reusable funds. This adapter does not convert an account or remove broker restrictions.

The individual Webull Trading API has no documented market-clock endpoint. Execution explicitly depends on the laptop's existing authorized **Alpaca US market clock**, queried read-only. It fails closed if that independent clock is unavailable, stale or closed. No Broker API access is assumed. CORE DAY orders provide an additional broker session boundary. Whole-share buys use bounded limit prices; supported fractional buys use a bounded cash amount below one share's current ask. No unbounded market buy is submitted. Conservative local cash and share reservations protect against provider endpoints updating at different times; they can restrict available trading until balances reconcile. Opening trades require an open instrument status; liquidation-only instruments may still be sold under the covered-share guards. Other clients can trade concurrently: this process serializes its own intents and checks observed broker orders, but cannot atomically lock the entire brokerage account.

## Analytics and scheduled reports

Reports contain provider-observed balances, settled/unsettled cash, holdings, exposure/concentration, open/rejected/partial orders, cumulative fill quantities/notionals and cash activities. HTML and CSV exports retain source timestamps and disclose gaps. The individual Trading API does not document historical account-equity access: equity charts build from private saved snapshots. Realized P/L, strategy win rate, investment return and drawdown remain unavailable until cost basis and cash flows can be reconciled; deposits are never presented as profit. Missing readings are null, not zero. A failed refresh preserves the last good report; account/mode selection must match saved reports.

`agents/webull/install.py` installs `webull-bot`, private state/defaults and two service/timer pairs. `webull-report.timer` is weekdays 15:20 America/Chicago when enabled after connection. `webull-automation.timer` is installed but never enabled by the installer. Installation before keys leaves both timers inactive. Run a read-only report successfully before enabling scheduled reporting.

## Primary references

- [Authentication/signature](https://developer.webull.com/apis/docs/authentication/signature/)
- [Token authorization](https://developer.webull.com/apis/docs/authentication/token/)
- [API environments](https://developer.webull.com/apis/docs/sdk/)
- [Stock trading](https://developer.webull.com/apis/docs/trade-api/stock/)
- [Rate limits](https://developer.webull.com/apis/docs/rate-limits/)
- [Current machine-readable API index](https://developer.webull.com/apis/llms.txt)
- [FINRA cash-account settlement guidance](https://www.finra.org/investors/insights/frequent-intraday-trading)
