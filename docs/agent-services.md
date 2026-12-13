# Shared owner services

This is the same source guide for Codex and Claude. These are existing laptop services, not assistant-owned accounts. The guide grants no new permissions. Use the tools available in the current session, and query only data relevant to the owner's request.

The local Desktop runs at `http://127.0.0.1:3000`. Its owner-only routes accept real loopback requests, or the authenticated owner through Tailscale. Keep existing Host, Origin, membership and provider checks intact. Do not forge identity headers or publish these local APIs. Use read-only calls for lookup requests; changes still require the user's authorization and current record versions.

## Source catalog

| Need | Existing source | Read interface and evidence |
| --- | --- | --- |
| Ring and sleep | Ultrahuman personal API through the Desktop adapter | `GET /local/health/api/summary?date=YYYY-MM-DD`; `GET /local/health/api/week?date=YYYY-MM-DD`. Implementation: `local-host/health.mjs`. |
| Food and nutrition | Desktop food log and USDA search | Food entries/totals are in the health summary. Search: `GET /local/health/api/foods?q=...`. Implementation: `local-host/health.mjs`. |
| Daily verse | The owner's ESV API and local reading plan | Widget implementation: `~/.local/bin/daily-verse-widget`; plan: `~/.local/share/daily-verse/plan.txt`; recent passage cache: `~/.cache/daily-verse/esv.json`. Details below. |
| Stocks/account and trading reports | Existing Alpaca bot CLI and owner report page | `~/.local/bin/alpaca status`, `orders`, and `report --days=30` are read-only broker operations. Private report page: `http://127.0.0.1:3000/local/alpaca`; JSON: `/local/alpaca/api/report`. Inspect `docs/alpaca-platform.md` for explicit automation policy, mode separation and order identities. Do not place trades just to test access. |
| Alpaca fake-money trading | Separate Alpaca paper runtime and private setup | Owner setup: `/local/alpaca?mode=paper`; readiness: `GET /local/alpaca/api/paper-setup`. `~/.local/bin/alpaca status --paper` reads the selected paper account. Missing paper keys require the private form, never chat. Paper-only keys and explicit manual limits are required; member books remain separately scoped. |
| Webull trading and reports | Webull OpenAPI adapter, awaiting private credentials | `~/.local/bin/webull-bot status` reports readiness without keys. Private setup/reports: `http://127.0.0.1:3000/local/webull`. `report --days=30` reads the selected broker account after connection. See `docs/webull-platform.md`; no account is connected until checked, and live automation needs explicit owner policy. |
| Saved personal context | Desktop MCP | `get_context`, `search_desktop`, `get_desktop_record` and their published schemas. Saved context is not continuous access to either assistant's conversations. |
| Bank/spending | OnePay native MCP and canonical Desktop snapshots | `get_data_hub_status`, `get_onepay_status`, and the published finance read tools. A running hub or saved OAuth entry does not prove successful provider access. |
| Kalshi account + guarded trading | Desktop-owned service: reads over HTTP/CLI, orders through the guarded CLI only | Private setup: `/local/kalshi`. Readiness: `GET /local/kalshi/api/status?mode=live`; account: `/local/kalshi/api/snapshot?mode=live`. CLI: `~/.local/bin/kalshi status|account|positions|history|market T|buy|sell|cancel|rules|stop|resume` (`kalshi-read` stays read-only). Orders preview by default and need `--confirm`; every order passes the guard in `local-host/kalshi/trade.mjs` against `~/.local/share/kalshi-bot/rules.json` (owner-approved caps; `approved:false` blocks all orders). Sells and resting orders are owner-only (`--owner`) unless rules `agentsAct=true` (owner set it 2026-12-13, so Claude/Codex/Local AI may place, sell, rest and cancel on their own). Rule parameters: `kalshi set agentsAct|wakeActs|stopLossPct|takeProfitPct|maxOrderUSD|maxDayUSD|maxWeekUSD|maxContracts VALUE --owner` (null = off; only with the owner's words). `wakeActs=true` lets the live-watch Local AI wake buy/sell/cancel/stop; `stopLossPct`/`takeProfitPct` make the live watch itself sell a whole position at the bid; `exitMode=risk` (default) scales them to the entry price: stop = avg − sl%×min(avg,1−avg), take = avg + tp%×(1−avg); `flat` = % of price paid. Stake per market by entry odds: `maxLongshotUSD` (<35¢), `maxTossupUSD` (35–65¢), `maxFavoriteUSD` (>65¢), held same-side contracts included; `maxLongshotPct`/`maxTossupPct`/`maxFavoritePct` = same as % of account value (cash + portfolio_value); tighter of % and $ wins. `maxOpenMarkets` = markets at once (held or resting; live watch covers 25), `maxTotalPct` = all exposure + resting buys as % of account. Claude on watch (`local-host/kalshi/claude-watch.mjs`): while anything is in play the live watch also runs headless Claude (haiku, Bash limited to the kalshi CLI + web search) on events and every 1 min, max 60/h; ACTED lines post to the owner chat. Judgment gate: `requireThesis` (buys need `--prob=P --why="who/what, history, why price is wrong"`), `minEdgePct` (prob − all-in price, in points), `categories` (comma list of Kalshi event categories or any). Never edit the rules without the owner agreeing to the numbers in chat. Owner Local AI has kalshi_market/buy/sell/cancel/rules/stop tools that call this CLI with owner authority (owner granted full access 2026-12-13); buy/sell preview unless confirm=true. No HTTP order route, no member/guest tool, no funding or withdrawals. See `docs/kalshi-readonly.md`. |
| Photos | Immich through the Desktop hub | `get_data_hub_status`, `get_photo_capabilities`, supported photo search/detail tools. Check source capability and freshness before requesting an operation. Originals remain in Immich. |
| Apple calendars and contacts | Existing iCloud connection | `get_icloud_connection`, `read_icloud_data`, `get_icloud_record`. Verify the connection first. This does not connect Apple Notes, Apple Reminders or Gmail. |
| Laptop metrics | Shared system report / hub | `get_data_hub_status` with system report, or the published system read tools. Hub metadata is also at `http://127.0.0.1:41820/api/status`. |
| Local AI | Desktop Ollama adapter | `GET /local/ollama/stats?days=7`; implementation: `local-host/member-space.mjs`. Do not include unrelated/private chat histories in checks. |
| Assistant usage | Desktop resources API | `GET /local/resources/digest?days=7`; implementation: `local-host/resources.mjs`. These are recorded usage estimates, not a provider bill. |
| Overnight work | Existing task CLI | `~/.local/bin/overnight list` reads queue/status. Adding work is a write and must be relevant to the user's request. |
| GitHub, Firebase, Cloudflare and other configured providers | Native MCP configuration | Discover available tools and verify the relevant provider. Claude and Codex have separate client registrations/OAuth storage even when using the same underlying account/API. Never copy OAuth caches between them. |

## Sleep correctness

Use the requested local date (`America/Chicago` for this owner), and inspect the returned timestamps rather than trusting the date in the URL.

The summary's `sleepFor(date)` may fall back to the previous day. It returns `sleep.day` and `sleep.stale`. A null sleep or stale fallback means the requested night's scored result is unavailable from that read; it does not mean zero hours. Preserve this limitation in the answer. Convert Unix seconds once into the owner's timezone. `ring.syncedAt` is the provider's last sync, not necessarily the sleep-session end time. The adapter caches provider reads for five minutes. A new sync can contain ring readings without a newly scored sleep record.

For comparisons use the actual nightly records, check session end dates, and deduplicate fallback sessions. Never use the same fallback night as separate observations. Placeholder goals in the app are not confirmed medical targets.

Example read (no credential is needed in the command):

```sh
curl --fail --silent --show-error 'http://127.0.0.1:3000/local/health/api/summary?date=2026-12-11'
```

This Ultrahuman adapter is independent of the hosted Health connector. A hosted connector error describes that connector; report it accurately. Never bypass a denial by that connector or disable its required review settings. Independently authorized Desktop sources retain their own access checks.

## Daily verse correctness

The widget uses the ESV API at `https://api.esv.org/v3/passage/text/`, not Bible Gateway's daily calendar. Its reading plan begins on **2026-12-10** and advances one entry per local day, wrapping by the plan length. Confirm the current `daily_index` implementation in the widget if it changes. Use the matching reference from `plan.txt`, then the matching local cache entry when present. If an API call is needed, follow the widget's `esv_fetch` implementation and keep its existing key entirely inside the local process. Never print or copy the key into chat, a prompt, source control or the ledger. Do not launch the GUI just to retrieve a verse.

## Connection state and boundaries

The shared launcher provides this guide on every normal Desktop owner Claude/Codex chat turn, including resumed conversations and owner-directed agent turns in People rooms, regardless of the working folder. People rooms keep separate ongoing owner sessions per room, provider and audience; guests never resume them using owner tools. Standalone CLI sessions and separate planning/automation providers do not use this launcher. The guide contains no passwords, keys, tokens or private records. See `docs/people-agents.md` for room collaboration and rendering boundaries.

MCP configuration and source catalogs describe available interfaces. Actual tool results establish access; provider timestamps establish freshness. A provider-specific expired login still needs the normal private authorization flow. A missing native MCP tool does not establish that an independently configured local Desktop service is missing. If a required local request is denied or a sandbox prohibits it, report the exact limitation and use the supported authorization path.
