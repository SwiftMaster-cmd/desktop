# Chat connection recovery investigation (task 11)

Investigated 2026-12-10 using read-only records in the owner's existing
`desktop-local/view-store/ux-YYYY-MM-DD.json`,
`desktop-local/server-log/requests-YYYY-MM-DD.jsonl`, and the
`bossmans-desktop-local` user-service journal. No message content or credentials
were needed. Times below are America/Chicago (CST).

## Observed usage

The queue describes a seven-day snapshot with 33 sessions, 392 taps, 25 recovery
button taps, and four lost turns. The raw files currently available cover Dec
8–10 only; days without files supply no evidence. At this investigation's first
read they contained 33 sessions, 427 taps, and 100 turn records: 77 done, 18
lost, three error, and two stop. The queue snapshot itself was not retained with these files, so its 392-tap
total cannot be reconstructed exactly; it must not be treated as a frozen copy
of current data.

The 25 recovery taps reproduce exactly: 17 `Retry now` and eight `Restart now`.
The digest's ten-entry slow-turn list includes four no-first-output losses,
which is one possible source of the queue's count; the queue does not retain
how that count was selected. That truncated list is not a count of all `lost`
endings. The raw event stream
contains 18. There are no recorded uncaught JavaScript errors in this window.

## Request timing and service lifecycle

Server request logging starts Dec 8 at 16:31:26. The first four lost turn records
precede it, so their transport cause cannot be checked against this log.

Each of the other 14 lost records has a corresponding `POST /local/claude`
request starting at approximately the same time: 13 starts differ by at most
170ms and one by 1.068s. All 14 logged responses are HTTP 200 with
`ClientAborted`, not server HTTP failures. This temporal match is strong evidence
of the same transport lifecycle, but there is no shared per-request identifier
in historical UX and request logs.

Examples:

| Client reports lost (CST) | Server stream open | Client elapsed | Delay after server observes close |
| --- | ---: | ---: | ---: |
| Dec 8 17:45:58 | 47.323s | 47.427s | 0.087s |
| Dec 8 18:03:02 | 25.938s | 594.482s | 568.496s |
| Dec 9 23:56:26 | 6.717s | 44.676s | 37.954s |
| Dec 9 23:59:03 | 17.673s | 86.350s | 68.632s |
| Dec 10 00:24:36 | 10.957s | 51.860s | 40.802s |
| Dec 10 01:56:54 | 84.512s | 206.079s | 121.543s |

The varying delays rule out a single fixed server request timeout as a complete
explanation. They are consistent with a dropped stream whose client read does
not reject promptly, including a suspended/backgrounded browser. Historical
records do not distinguish suspension from a network interruption.

Service journal entries confirm several manual/service restarts on Dec 8;
one loss at 15:05:01 is followed by a restart at 15:05:07, and another turn
spans a restart at 15:59:42. Restarts can interrupt runs, but cannot explain all
losses: the journal shows no host restart between Dec 9 12:06:44 and the
Dec 9/10 examples above. The fix therefore needs connection recovery as well
as preserving the existing idle-only update protections.

The eight browser `Restart now` taps align with five HTTP 409 busy responses
and three HTTP 200 accepted responses, 552–944ms after tapping. Their accepted
updates appear in the journal at Dec 8 17:26:00, 17:37:28, and 17:52:25.
Separate periodic HTTP 403 update requests occur about every two seconds;
`ui-flow.mjs` sends those local curl requests without the Origin required by
`codexAccessError`. Those are automated apply attempts, not evidence that
browser restart taps fail authentication. The task does not change deployment
or access controls.

## Client failure mechanism and neighboring paths

The original client waits indefinitely in `reader.read()` on a silent open
stream. Its initial chat POST has no connection deadline, and EOF does not
require an explicit terminal event. Losing a connection before the server's
session identity arrives also leaves the client without the identity needed to
recover the accepted run. On failure it marks the local turn finished and then
loads transcript history; recovery must avoid posting the prompt again.

History polling is the neighboring recovery path: it needs a bounded request,
a single in-flight reconciliation, and a wake-up on foreground/online events.
Claude and Codex share this client; Together also streams through it. The server
already lets runs continue when a browser detaches. These NDJSON routes have no
response heartbeats (neighboring terminal/native Codex SSE routes do), so silence
alone cannot distinguish a healthy long tool call from a dead transport.

## Implemented recovery

The shared client gives initial headers/error bodies and silent stream reads a
45-second deadline. A return from the background or an online event detaches a
pending viewer immediately. EOF without `result`/`local_error` also enters
recovery. Recovery reads the server's transcript; it never repeats the message
POST and never sends Stop just to detach. A healthy silent assistant therefore
continues through history polling, without requiring a manual retry.

History reads have a ten-second deadline, one in-flight request per conversation,
and automatic backoff on failure. Working state stays active between requests,
including retry delays, preventing a second message from racing the accepted
turn. Partial replies remain visible while a still-running transcript catches
up. Existing-session identity is preserved; if only the initial run/task frame
arrived, recovery resolves that exact task's session rather than choosing the
latest conversation. If no identity arrived at all, delivery remains uncertain
and the prompt (including attachment references) is preserved for review.

New recovery action events record provider, phone/wide layout, visibility, and
recovery reason. They contain no prompt, device identifier, or user-agent string.
This permits future layout attribution; it cannot identify a historical physical
device. No server restart, access-control change, or deployment-tooling change
is part of the implementation.

Validation includes transport tests for stalled reads, truncated EOF, terminal
events, split UTF-8, cancellation, and bounded history fetch/body reads. Browser
scenarios mount the real Claude/Codex/Together surface at phone and wide sizes
with synthetic requests, including foreground resume, transient history failure,
overlapping retry events, exact task identity recovery, and lagging transcripts.

## Device attribution limit

Existing UX batches contain only a random session ID, timestamp, string table,
and events. Neither their metadata nor server request logs record a device
kind, user agent, origin, or foreground transitions. A session spanning these
losses is not proof of a particular physical device. It would be inaccurate to
claim the historical failures were specifically on a phone or laptop. Recovery
must work for both; future diagnostic events should record only coarse device
kind, visibility, phase, and elapsed time, without text, credentials, or a
persistent device identifier.
