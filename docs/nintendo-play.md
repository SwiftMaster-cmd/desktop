# Nintendo Switch play activity

Read-only, owner-only. Code: `local-host/nintendo.mjs`, wired in `local-host/serve.mjs`. Tests: `test/nintendo.test.mjs`.

## Routes

| Route | What it does |
| --- | --- |
| `GET /local/nintendo/setup` | Owner sign-in page (PKCE `session_token_code` flow; iPhone: press-and-hold Copy Link, then Paste & connect). |
| `GET /local/nintendo/login`, `/callback` | Sign-in steps used by the setup page. Recent PKCE sign-ins are kept by `state`, so reopening the page reuses one. |
| `GET /local/nintendo/status` | `connected`, `needsSignIn`, `linkedAt`, `lastOkAt`, `lastErrorKind`, `backoffUntil`, `titles`. Check this before calling data current. |
| `GET /local/nintendo/play?days=14` | Titles (title, titleId, platform, minutes, days, firstPlayed, lastPlayed) plus recent per-day minutes. |
| `POST /local/nintendo/sync` | Force a sync. |
| `POST /local/nintendo/disconnect` | Forget the session. |

## How it runs

- `tick()` runs every 5 min and syncs at most once an hour.
- A 429 waits at least an hour, or the `retry-after` value. Other failures back off from 5 min, doubling up to 6 h. An auth failure sets `needsSignIn`, and only the owner can fix that at `/local/nintendo/setup`.
- The session token and pending verifier are AES-256-GCM encrypted on disk. The key is in `~/Vault`. Neither ever leaves the module or appears in a route.

## Changing it

Keep it read-only: no purchases, parental-control writes or friend actions. Every route goes through the owner `accessCheck`, so members and guests get nothing. Add a mock test for any new parse path (`api` and `fetchImpl` are injectable). Agents never sign in for the owner; send them the setup link.
