# Unsent Codex conversation drafts

The Codex composer keeps one unsent draft for each conversation and one for New conversation. Switching conversations, using New chat, reconnecting, or visiting Claude and returning restores the matching draft. The conversation chooser labels nonempty drafts. No message is sent by switching or restoring a draft.

Drafts live only in the mounted browser controller. Lock and reload clear them; they are not copied to browser storage, Firebase, a native transcript, or another participant. The existing native conversation index permits 1000 threads; at most those 1000 drafts plus one new-conversation draft are retained. If that bound is exceeded, switching is blocked with the current text intact rather than evicting another draft. Copy or clear the current text to continue.

Creating a native thread moves that new-conversation draft to its actual thread. A confirmed send clears only the submitted draft revision, even if confirmation arrives while the chat is hidden or after reconnection. A newer edit, including an edit then revert, remains unsent. Failed or uncertain submission retains its draft and never automatically retries. Existing uncertain-outcome inspection, history/stream guards, approvals, settings and sandbox permissions are unchanged.

This is an independent usability component of the existing separate Codex chat. It does not implement the Together room, shared transcript/invitations, provider eligibility, retention controls or shared planning. The owner's separate laptop branch and running service are unchanged. Publishing the website assets does not activate a different laptop source version.

`test/codex-drafts.test.mjs` mounts the actual controller with synthetic transport. `scripts/qa/codex-drafts-server.mjs` delivers that controller over disposable HTTP for desktop/mobile comparison, conversation switches and held send confirmations. Neither invokes native models or reads production conversations.
