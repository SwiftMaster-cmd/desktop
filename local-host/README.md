# Local host

Runs the built desktop (`dist/server/index.js`) on this laptop with the Claude & Terminal routes (`/local/*`).

```
npm run build
node local-host/serve.mjs          # PORT, HOST, DESKTOP_DATA optional
```

Private data stays outside git in `DESKTOP_DATA` (default `../desktop-local`): `.env`, `bucket/`, `claude-sessions.json`.

Codex is available alongside Claude through `/local/codex/*`, using the installed Codex app-server and existing laptop sign-in. See [Codex chat](../docs/codex-chat.md). No API key is required for the existing ChatGPT login; the cloud-hosted interface cannot run the laptop process.
