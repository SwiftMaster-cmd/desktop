# Walmart purchases

There are two read-only, owner-only sources:

| Source | Code | Data |
| --- | --- | --- |
| Purchase history (full receipts) | `local-host/walmart-history.mjs` | Every order (in-store, pickup, delivery, shipping) with every item, in `desktop-local/walmart/purchases.sqlite`. |
| Order mail (fallback) | `local-host/walmart-orders.mjs` + `walmart-mail.py` | Orders from Gmail. The mail shows only the first 3 items, so item lists are partial but totals are exact. |

## Routes

| Route | What it does |
| --- | --- |
| `GET /local/walmart/setup` | Owner connect page on a laptop: paste "Copy as cURL" from a walmart.com/orders request. It shows live sync progress. |
| `POST /local/walmart/connect`, `/disconnect` | Store or forget the browser session. |
| `GET /local/walmart/status` | `connected`, `needsSignIn`, `lastOkAt`, `restingUntil`, `backoffUntil`, `progress`. |
| `GET /local/walmart/purchases?days=90` | **Only that window** (default 90 days, newest 200 max); for "how many orders total" use `orders`/`items` from `/local/walmart/status`. Orders and items: money, store, payment, qty, unit/line price, discount, brand, category, size, UPC, nutrition when known. |
| `POST /local/walmart/sync-history` | Force a history sync. |
| `GET /local/walmart/orders?days=30` | Mail summary: orders, canceled, spent after refunds, saved, usual items. |
| `POST /local/walmart/sync` | Force a mail check. |

## How it runs

- History syncs every 6 h (tick every 15 min). An order email triggers a history pull about 1 min after the Gmail doorbell.
- Pacing is gentle: 7-11 s between requests, 2 pages per incremental sync, 5 product lookups. A full walk happens only when history is empty.
- A Walmart bot check makes it rest 12 h (`restingUntil`) and then resume on its own, with no re-paste, no DM and no requests while resting.
- An expired session pauses it and sends one Discord DM to the owner.
- Product-page bot checks pause only the enrichment step (product pages plus Open Food Facts).
- Cookies are AES-256-GCM encrypted. The key is `~/Vault/walmart-connector.key`, refreshed from Set-Cookie, and never returned by a route.
- Item prices already include the 10% employee discount; the subtotal is before it.

## Changing it

- GET only: never add to the cart, checkout, returns or account edits.
- Don't speed up the pacing. Bot checks cost a 12-hour rest.
- Dedupe by order id plus content hash, and refetch active orders.
- Use mock tests (`fetchImpl` is injectable). Never paste a real cURL into a test or a log.
- Tests: `test/walmart-history.test.mjs`, `test/walmart-orders.test.mjs`.
