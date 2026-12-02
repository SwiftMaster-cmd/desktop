# Codex chat on the laptop Desktop

## Shared phone chat (`/local/codexchat`)

The shared Claude/Codex chat uses `codex exec` for each turn. Read-only uses `read-only`; Edit files uses `workspace-write`; explicit Full access uses `danger-full-access` with no approval prompts. This also applies to resumed conversations. The launch receipt reports the effective mode and sandbox, and the saved session records the most recent effective sandbox.

To enable full system access for Auto turns, the laptop owner runs:

```sh
/home/misha/.local/share/node-v24.22.3-linux-x64/bin/node /home/misha/Documents/Codex/2026-11-24/fir/work/desktop/scripts/enable-codex-system-access.mjs
```

The helper first checks that the laptop user can read the active host service state, writes the private `codex-chat/access.json` opt-in, then runs the existing idle-safe reload. From a native laptop terminal it waits for that reload to complete. From Desktop Terminal it detects the host service cgroup and schedules the same helper in an independent systemd user unit, so it can return instead of waiting for its own terminal to close. A scheduled message does not mean the reload is complete: after the command returns, close that Desktop Terminal with `exit` or Close. Reload still waits for every assistant and terminal to be idle, and the scheduling unit survives the host restart. No terminal or assistant is stopped automatically.

`--disable` removes the Auto opt-in. Read-only and Edit files remain explicit restricted choices. Missing, malformed, or disabled opt-in data does not expand Auto access. Full access is the operating-system user's access, not root, and managed restrictions can still apply. The helper does not change a running turn's permissions; the next turn uses the new mode after host activation.

## Separate native app-server route (`/local/codex`)

Open the owner’s Tailscale Desktop, select **Codex** in the Claude chat selector (or Tools → Codex), and send a message. Claude and Terminal remain separate. Codex offers native saved conversations, streamed assistant messages, tool progress, explicit approvals/questions, Stop, and Previous/Next reading pages that fit phone and keyboard-sized viewports.

The local host launches the installed `codex app-server --listen stdio://`, using Codex’s existing sign-in and configured model by default. It does not read, copy or expose an OAuth token or Site AI key. Optional model choices come from the installed app-server catalog; a catalog entry is not an entitlement guarantee. A completed real turn is the access check. Codex ChatGPT plan usage and its limits are separate from Site AI’s dollar ledger. No new provider, credential, paid service or scheduler is provisioned.

`/local/codex/*` routes use the laptop’s owner-only boundary: loopback or the configured Tailscale owner through the loopback reverse proxy; public-tunnel/Cloudflare traffic, other Tailscale users, non-loopback peers and cross-site writes are rejected. The existing co-op guest wall runs first. Requests receive no-store headers. These routes are not exposed by the cloud Worker and do not bridge secrets through Firebase. Codex requires the laptop to be running and reachable, like Claude.

New conversations start read-only with `approvalPolicy: on-request` and approvals routed to the user. **Edit selected folder** is an explicit new-chat choice, using `workspace-write`; no full-access/bypass mode is offered. Command/file approval supports approval once or decline, never policy amendments or session-wide grants. Additional native permission requests are declined, and unsupported MCP credential/form flows direct the owner to Codex rather than collecting or granting them silently. Server prompts are tied to the original thread/request and expire when resolved. The model is not allowed to submit its own approval.

Only conversations created through Desktop are indexed/read by these routes. The existing private `DESKTOP_DATA` directory holds a bounded `codex-sessions.json` metadata index (IDs, titles, folder, model and mode). Native Codex thread history remains authoritative; raw conversations are not copied into another canonical store. Writes use an atomic rename and serialized index changes. A fresh native thread is explicitly recognized as not yet materialized until its first message; other source failures are not treated as empty history. History is paginated through the installed protocol, with exact older-page cursors.

The browser keeps content/drafts in memory. Lock clears the conversation, pending questions, draft and folder/model choices. Generation guards prevent late reads, stream events or errors from an earlier session from restoring content. Leaving the view or losing the browser stream does not stop an explicitly requested server turn. Stop invokes `turn/interrupt` and waits for the native completion state. SSE reconnects never start a new turn. A stable client message ID and in-process request fingerprint prevent duplicate submission; recent native message IDs are checked on reopening. Unknown submission outcomes retain the draft and require an explicit recheck rather than automatic resend. This is not a claim of an unbounded durable exactly-once ledger.

Only display-safe native fields are forwarded: assistant/user messages, command/file-change details and tool status. Raw reasoning and MCP arguments/results are excluded. Text is rendered literally; Codex output cannot inject site markup or run a supplied browser action. Pending approval previews are sourced from native requests and file-change items.

Validation uses `test/codex-local.test.mjs`, `test/codex-chat-ui.test.mjs`, and `scripts/qa/codex-server.mjs` with a synthetic stdio process. Cases include native-first-message behavior, safe settings/auth metadata, thread ownership, replay/mismatch, concurrent turns, fast completion, Stop, approvals/questions, disconnect/restart, CSRF/public/guest denial, literal rendering and account-lock/late-event handling. Browser QA checks real controller streaming, multi-turn history, approval continuation, paging and 412px phone/short heights. A separate real native smoke turn uses only an explicit harmless connection-test prompt and the existing Codex login; it reads no personal records.

The [official Codex app-server documentation](https://learn.chatgpt.com/docs/app-server) describes stdio initialization, threads, turn events and approval requests. Protocol bindings were generated from the installed CLI (`0.165.0`) to check exact field names; no generated bindings or credentials are shipped to the browser.
