# Local chat through Ollama

The Chat dock has four chat providers: Claude, Codex, Together, and Local. Terminal remains the fifth dock item. Local uses the owner's configured Ollama host and model, reached by the laptop; the browser never connects directly to the model host.

The private `DATA_DIR/members.json` configuration has an `_owner` entry with `ollama`, `model`, and an optional `system` prompt. These values remain outside the repository. Existing member entries and member chat histories are preserved. Owner chat history is kept under `DATA_DIR/members/_owner-local/`; this reserved directory cannot collide with a member's generated storage name.

`/local/ollama` streams a response to a submitted message. `/sessions`, `/history`, `/stop`, and `/rename` support reopening and managing conversations. The owner gate runs before these routes; guest/member identities cannot reach them. Writes require a matching same-origin header. Active runs and cancellation are scoped to their owner/member. Local activity participates in safe-reload checks.

Local receives its own conversation history (up to the last 20 messages) and its system prompt. It does not receive saved Desktop context, private Claude/Codex conversations, file contents, permissions, or a working directory. Its messages are not sent to Claude for summaries. File attachments are unavailable for this text chat. It has no tools for executing commands, editing files, or browsing. If the configured model host is off, the chat reports the connection problem rather than falling back to a cloud provider.

Verification includes owner/member isolation, streaming and interrupted replies, explicit cancellation, persistence and continuation, separate demo conversations, safe reload, and the real chat controller at phone and desktop widths. A real configured-host smoke check can use a temporary data directory and synthetic prompts without creating production conversations.

Ollama's request format and streaming contract are documented at https://docs.ollama.com/api/chat .
