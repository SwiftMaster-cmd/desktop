# Agents in People chat

The owner can use `@codex` or `@claude` in a member or guest room with the installed owner's tools and connections. Shared `@codex!`, `@claude!` or `@ai!` lets everyone address that agent without tagging, at their own access level. Codex requests from a participant without an active grant wait for the owner's once or session approval; an approved session covers subsequent untagged requests from that participant. The owner's `@codex!!` or `@claude!!` ends that shared mode. Private owner sticky agents do not follow other participants' messages.

## Shared owner work

Owner-directed requests, replies and progress are shared with everyone in the room by default, so guests can follow the work and collaborate. Being in the room alone does not grant the owner's tools. Guest/member sticky agents are separate: their commands cannot stop or replace the owner's agent. Guest activity has a separate reply allowance.

The owner can explicitly select **Only you** for a private request. History, live events, presence and nonowner agent transcripts filter these messages on the server. Private requests use a separate native session from shared work, so later shared turns do not inherit the private conversation. Existing room session metadata migrates into the private audience; unrelated private chat histories are never merged into shared work.

Full owner tools run under the same shared `createAgentLaunches` wiring as the normal Claude/Codex chat. They receive the service catalog, task coordination and exact Kit reply instructions on every new or resumed turn. Codex inherits the existing configured Auto access; full access applies only when the owner's existing `codex-chat/access.json` opt-in has schema 1 and `autoFullAccess: true`. This feature does not edit permission settings, create keys or copy OAuth sessions. Each provider's own authorization still applies.

The owner has an ongoing native session for each room, provider and audience. The private room session index is written atomically and owner runs are serialized. A failed or interrupted request is never automatically replayed into a new session: a failed write may already have acted. An owner can stop their active room agent without stopping a guest's task. Saved Desktop context remains available through the owner's configured tools.

## Guests and members

Server-selected identities determine tools. Unapproved guests get web-only Claude and no owner files, settings or MCP connections. Members retain only their own workspace/book scope. A guest Codex request or a request for a missing capability becomes an owner approval proposal. Sending a role, visibility or another message ID in a request does not grant owner tools or private history. Shared owner results are available through guest routes; explicitly private results are excluded.

## Request and session approvals

Guest ideas can request a capability the guest does not have. The owner sees the exact stored request and can approve it once, allow owner tools for that session, or decline. Only authenticated owner actions can grant access. Proposals use versions and are consumed before execution, so stale or duplicate approval cannot rerun a task. An approved request runs as an owner-authorized delegation, with the original guest and approval recorded; it does not promote the guest's account role.

**Approve once** authorizes only that exact proposal. **Allow owner tools this session** authorizes subsequent requests to that agent from the same guest's signed-in device in this room. This is full delegated access to laptop files and configured accounts within the owner's existing runtime permissions; results are shared in the room. The approval control discloses this scope before granting it. Private data is not categorically inaccessible after the owner explicitly grants full tools. Secrets remain excluded from agent replies.

Session grants are temporary, expire after two hours and on server restart, and can be ended by the owner. They are checked again before queued work starts. Another room, agent, requester or newly signed-in device does not inherit the grant. No guest is granted access merely by installing this feature. Each one-time approval and session grant has its own native conversation scope, separate from the owner's private conversations and other grants.

## Kit replies

People and the main chat share the same Markdown/widget parser. Agent replies support Kit views, visualizations, calculations and quick replies; human messages remain literal text. Bot replies have a larger bounded size so complete Kit scripts survive storage.

Views run in opaque-origin script sandboxes with a restrictive CSP: no network, embedding, site cookies or parent-page access. The host checks each source window before accepting resize, copy or draft-prefill messages. Suggestions fill the composer; they do not send messages or execute laptop commands. Code examples run only after a tap inside a separate sealed browser sandbox.

`kit.store` persists bounded JSON state scoped to the room. Owner-authored shared agent views can expose shared boards and games to room participants. Explicitly private views use a separate owner-only store. The backend validates the source agent message and audience, validates names and operations, and uses versioned serialized writes. Shared views cannot read the private store or the normal owner's global view store. The guest door serves an exact allowlist of public renderer assets; it does not expose owner runtime modules or private files.

Existing messages that were already shared remain part of their original history. Provider connectivity and freshness require an actual authorized tool result; a catalog entry alone is not a connection check.
