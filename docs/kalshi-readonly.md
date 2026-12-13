# Kalshi account reader

The private owner page is `/local/kalshi`. This connection aggregates the owner's account data only. It cannot create, change or cancel orders, move money, manage keys, or enable trading. There is no live-order switch and no member/guest Kalshi tool.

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
