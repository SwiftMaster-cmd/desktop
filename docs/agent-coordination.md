# Codex and Claude task ownership

The local host gives each requested assistant turn its own task entry, process, conversation, and resource claims. Both assistants receive a bounded summary of active tasks and recent outcomes. This shares task status without copying private chat histories between providers.

The private DESKTOP_DATA directory contains agent-coordination.sqlite, its SQLite WAL files, and the durable task change history. SQLite transactions atomically check and acquire claims even if two local host processes start work together. Read-only turns can run alongside editing turns. Edit turns automatically reserve their working folder; ancestor and descendant folder claims conflict, including symlink aliases. Use separate Git worktrees or independent working folders for simultaneous coding edits.

Each task can add path, record, or browser claims. Existing claims cannot be silently dropped or narrowed. Record claims use provider/module/record scopes; a parent scope conflicts with child records. Browser claims identify an exclusive browser session. Claims coordinate participating Desktop turns; they cannot enforce external provider versions or stop an unrelated program from writing. Assistants must reread shared records and use existing optimistic version checks.

The launcher receives a per-task random capability, which is excluded from public task lists, context, and history. It passes DESKTOP_TASK_ID, DESKTOP_TASK_TOKEN, and DESKTOP_COORDINATION_DATA to that process. The CLI can update only the task matching its capability; selecting another task ID without that task's capability is rejected. The HTTP launcher must keep these capabilities server-side and retain its existing owner-only authentication boundary.

## Assistant commands

Use the absolute path to local-host/agent-task-cli.mjs supplied by the launcher:

~~~sh
node /path/to/desktop/local-host/agent-task-cli.mjs list
node /path/to/desktop/local-host/agent-task-cli.mjs context
node /path/to/desktop/local-host/agent-task-cli.mjs note 'Draft prepared; validation remains.'
node /path/to/desktop/local-host/agent-task-cli.mjs claim path:/project/new-file.mjs
node /path/to/desktop/local-host/agent-task-cli.mjs claim record:calendar/events/event-id
~~~

Acquire a claim before making the associated change. Conflicts return exit code 3 and the owning task, so independent work can continue while shared edits wait. Notes and record identifiers must omit credentials and unnecessary private content. A denied claim does not terminate another task.

## Lifecycle and recovery

The launcher records process start, session/run identifiers, progress, claimed resources, and the final turn state. Completed means the turn ended; it does not certify the errand's success. A recorded summary must distinguish work performed from work verified. Failed, interrupted, and cancelled remain distinct.

The launcher calls attachProcess(task.id, child.pid) immediately after spawning a native process. Reconciliation releases claims only when that recorded assistant process is demonstrably gone or its Linux process identity has changed. Until a child is attached, the launcher process owns the claim. A new host instance never interrupts another live process's claims just because its own in-memory map is empty. This preserves a native process's resources when it survives a server restart.

Run the focused regression suite with:

~~~sh
node --test test/agent-coordination.test.mjs
~~~
