# Audio and automatic updates

- [x] Inspect audio ownership and the existing safe reload path.
- [x] Remove idle playback, mix requested effects and release inactive audio.
- [x] Publish successful builds and refresh only after assistants are idle.
- [x] Verify regressions, build and activation state.
- [x] First live activation: idle-safe host restart completed on December 2; the running service reports automatic refresh enabled and its validated build current.

Automatic refresh must preserve running assistant processes, unsent drafts and open editing state. Build publication follows validation; incomplete or failed builds cannot trigger refresh.

Polish: hidden conversations' drafts, attachments and unsent terminal input also block browser refresh, including manual refresh-button activation. Audio teardown disconnects its mixing graph and invalidates late resume requests. Idle build polling reads only the small marker; bundle hashes are verified on discovery and immediately before activation.

Sound-test buttons play directly inside the user's tap, preserving mobile user activation. Browser-discarded audio contexts recover on the next intentional effect; ordinary taps never recreate them. Verification: 33 focused audio/refresh/chat tests and 105 development/resource regressions passed; the build is validated. Physical-phone music playback and first live host activation remain unverified.

The sound kit creates no audio context for ordinary taps or settings. Explicit effects use ambient mixing, suspend after their audible tail, and release on mute, zero volume, hidden frame/page or navigation. There is no silent audio element or exclusive playback session. Device silent mode is respected.

`build-site.mjs` validates its output and atomically publishes a hash-checked `dist/build-ready.json`. The local host watches that marker and waits for fifteen seconds of known idle across tracked tasks, both chats, Together, orchestration and open terminal sessions. It exits only its own supervised service; the existing systemd `Restart=always` restarts it. Existing chat version polling refreshes idle screens while retaining the composer protections. Unknown activity or an incomplete build blocks activation. Standalone hosts never exit without a supervisor.

For initial activation on an older host, successful builds automatically schedule the existing `safe-reload.mjs` helper where user-service access is available. Restricted builders retain the completed marker for host activation and report `pending-host`; they do not claim to have restarted anything. No elevated-permission path is added.

Desktop Terminal belongs to the host service, so a reload command running there must not wait for that same terminal to close. The access launcher now schedules the helper in an independent systemd user unit and returns with instructions to close its terminal. Native laptop terminals still wait for completion. The helper reports which activity is blocking activation and leaves the service untouched on timeout. The original blocked launcher terminal was closed after verifying it had no other work, and the host was safely activated from outside its service. The 31 focused launcher, access, reload and automatic-refresh checks pass.

Live automatic refresh was then verified by publishing a fresh completed marker for the same hash-validated bundle: the watcher detected it, waited for idle, exited under its existing supervisor, and restarted with the new build ID. `/local/update-status` returned `automaticRefresh: true`, `state: current`, no pending build and no error; the Desktop page returned HTTP 200.
