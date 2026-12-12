# Alpaca trading and reports

The installed `~/.local/bin/alpaca` delegates to this repository's `local-host/alpaca/cli.mjs`. Provider credentials, owner rules, execution state and reports stay outside Git. The older read-only connector on port 8789 remains separate and unchanged.

## Current activation boundary

The saved owner policy is unapproved, live, VTI/VOO only, $50/order, $50/day, $100/week, cash only, no options or shorting. VTI is a protected core holding; its sales require an explicit owner request. Automatic sales also require `sell.allowed=true` for non-core holdings. This implementation does not change those choices or choose an investment strategy.

Live account reads work. The account was unfunded at the original verification. Paper credentials are separate; check the private paper setup status for current readiness. Neither a passing simulator nor a successful account read proves a brokerage fill.

## Paper setup

Open `/local/alpaca?mode=paper` as the authenticated owner. The paper setup form verifies keys against the fixed paper API with a read-only account request, then saves them privately in `~/Vault/alpaca-paper.env`. Keys never appear in chat, URLs, responses or browser storage. Missing, rejected and unchecked connections remain distinct. Setup uses version checks and preserves existing keys when verification fails. It never substitutes live credentials or changes the live account's policy.

The owner separately chooses and approves manual paper limits in that page: allowed symbols, per-order/day/week caps and the saved sales policy. Current limits are displayed before approval. Cash-only, long-only, US equity and regular market-hour checks remain enforced. Protected core and payday settings are preserved; price-trigger automation is not enabled by setup. Installing this feature does not approve any trading policy or place a test order.

The owner's Local AI has `alpaca_paper_status`, `alpaca_paper_buy` and `alpaca_paper_sell`. These always invoke the guarded CLI with `--paper`; buys and sells require a stable request ID, support dry previews and preserve blocked/unconfirmed receipts for explicit reconciliation. Paper sales represent explicit owner requests; no live sale tool is added. Main owner Claude/Codex can use the same existing paper CLI. Member book tools continue to address their existing Webull books; connecting the owner's Alpaca account does not create member subaccounts or grant members the owner's account.

## Commands

```sh
alpaca status
alpaca orders
alpaca report --days=30
alpaca automation                  # preview only; no orders
alpaca reconcile
alpaca buy VOO 10 --dry
alpaca sell VOO 0.01 --owner --dry
```

An actual explicit order requires a stable `--request-id=...`; retry that same identity after a transport failure. The execution ledger will reconcile it rather than create a new order. An unconfirmed submission blocks later orders until the broker confirms its state. Never clear state or invent a new identity to get around this block. `alpaca stop` stops both live and paper; `alpaca stop --paper` stops paper only. `resume` clears the selected account's stop switch but does not approve rules or enable automation.

`--paper` selects `~/.local/share/alpaca-bot/paper-rules.json`, separate paper state and separate credentials. Paper credentials can be supplied privately through the existing local connector setup, or `~/Vault/alpaca-paper.env` with `ALPACA_PAPER_KEY_ID` and `ALPACA_PAPER_SECRET`. Never put keys in chat, a task ledger, Git or command-line arguments. The runtime will not use live keys for paper.

## Explicit automation rules

`automation.json` (or `paper-automation.json`) starts disabled with no rules. The owner must choose securities, buy amounts, sell quantities and price thresholds before enabling it. Each rule specifies `id`, `symbol`, `side`, `when` (`at-or-below` or `at-or-above`), `price`, and either `usd` for buys or `qty` for sales. `qty` can be `all`, bounded to available long shares. Changing a trade rule requires a new configuration `version`; each rule can execute once per Chicago date/version. Rule content changes under an existing identity are rejected. Quote bid and ask must be positive, uncrossed and at most 60 seconds old.

The scheduled command is `alpaca automation --execute`; it still requires enabled automation, approved global rules and every execution check. A disable or rule change is rechecked immediately before submission. No report endpoint can enable trading or place/cancel orders.

Payday buys require an owner-approved `payday.anchorDate` and `payday.periodDays=14`. The old approximate ten-day test is removed. A declared period has one stable order identity. Missing anchors, insufficient cash, closed markets and unapproved rules are reported rather than treated as successful trades.

Linux `/usr/bin/flock` serializes this engine's executions and releases the lock if a process dies. The ledger is bound to the selected broker account and mode, persisted and fsynced before order submission. Broker fills, observed recent closed orders and outstanding reservations feed caps. Pending sell quantities and broker `qty_available` bound sales. Other applications trading directly with Alpaca cannot be serialized by this local lock; their newly observed orders are counted, but simultaneous external trading can race any local snapshot.

## Reports

The private phone/laptop page is `/local/alpaca` on the existing Desktop/Tailscale origin. Refresh is read-only. Full HTML and CSV exports are linked there; JSON is `/local/alpaca/api/report`. These routes preserve the existing owner-only boundary and do not expose an order API.

Daily read-only reports run at 15:15 America/Chicago on weekdays while the laptop/user session is available. Artifacts are stored under `~/.local/state/alpaca-bot/reports/` with private permissions. Reports show account equity/cash, exposure/concentration, unrealized P/L, observed equity history, broker fills, pending/partial/rejected orders, transfers, income, fees and data completeness. Last-good snapshots retain their original timestamp when a newer read fails; stale/failed refreshes remain visible. Missing measurements stay unavailable, never fabricated zeroes.

Deposits are separated from investment performance. Returns and observed daily drawdown are withheld if transfers, missing values or unreconciled actions confound the result. Realized/tax P/L and strategy win rates remain unavailable without fully reconciled opening lots and the broker's cost-basis rules. This report does not invent those values.

Sources: [Alpaca order lifecycle](https://docs.alpaca.markets/us/docs/orders-at-alpaca), [paper/live separation](https://docs.alpaca.markets/us/docs/paper-trading), [activities/pagination](https://docs.alpaca.markets/us/docs/account-activities), [portfolio history](https://docs.alpaca.markets/us/reference/getaccountportfoliohistory-1).

Verification: `node --test test/alpaca-*.test.mjs`; `node scripts/qa/alpaca-check.mjs` uses synthetic data in a separate headless browser at phone and desktop sizes. Brokerage preflight uses GET-only access; real-money orders are not used as setup tests.
