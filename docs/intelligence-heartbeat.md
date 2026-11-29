# Event Stream and independent intelligence heartbeat

This implements the owner's four-part checklist using the existing Firebase
sources, private R2 binding, linked Desktop account, Intelligence publisher,
Composition adapters and encrypted Site AI configuration. The Codex engineering
automation is separate and its policy/configuration is unchanged.

## Actual coverage

| Requirement | Implementation |
| --- | --- |
| Universal event schema | Versioned metadata: monotonic ID/cursor, kind/action, actor/source, operation ID, observed time, original occurrence time when known, references and safe summary |
| Cross-system detection | Bounded source digest/version checkpoints for context (including environments), Foundations, notes/shortcuts, contacts/Harvest, planner, Intelligence, Compositions and Development |
| Interactions/buttons | Registered page/control metadata only; no typed text, button text, URL query, credentials or record payload |
| Persistent/incremental history | Account-scoped append-only observations and successful connector action events; paginated shared cursor and explicit per-caller review acknowledgments |
| Independent worker | Native Sites cloud schedule invokes authenticated run_intelligence_heartbeat; no browser timer or running Linux machine is required for that cloud task |
| Freshness/dependencies | Exact changed/unavailable record IDs, stale insight identities and dependent composition output IDs; permitted implemented compositions can reconcile using their prior effective inputs |
| Queue/claim/recovery | Evidence-based priorities, exclusive account and tick leases, idempotent requests, three-attempt pre-submission recovery; ambiguous provider submissions stop automatic replay |
| Assistant interface | Summary, activity/changes/review cursor, prioritized work, claims, sourced publication, execution receipts and explicit reassessment requests are live MCP schemas |
| Automatic intelligence | At most one model job per tick; current understanding/pattern reassessment, cross-source synthesis and daily optional discovery through existing validated Intelligence/Radar publication |
| Owner authority | Website-only pause/permissions/limits; no assistant tool can enable more sources, raise the cap or change the owner configuration |

“Source change” means an observed difference, not a claim to have captured every
intermediate edit. Initial baselines have unknown original occurrence times and
are not fabricated historical mutation events. Polling can miss intermediate
changes; provider-push capture and transactional per-module outboxes remain
planned. External Apple/Google records are not implicitly polled or authorized.
Interaction delivery retries while the signed-in page is open and is best effort;
the in-memory buffer is cleared on account lock to prevent cross-account replay.

## Account and model boundaries

All website operations use verified Site plus Firebase identity; connector work
uses the existing linked refresh path and UID verification. The scheduled writer
also requires the account-scope identifier from get_heartbeat_summary. A later
Firebase link change cannot silently run the old schedule against another account.
This identifier is not a credential. Browser verification uses a same-origin, Site-authenticated API wrapper restricted to this one operation; the server forwards its trusted caller identity through the same linked-account MCP dispatcher. The platform reserves the external /mcp transport for connector OAuth, so browser verification never forwards a browser Firebase token or fabricates a caller identity.

The worker reuses the existing encrypted Site AI key. Personal context requires
the existing Site AI sharing switch plus the worker's explicit source allowlist.
Initial allowed AI sources are Living Context, Foundations and existing consented
insight feedback. Contacts, notes and planner sources require explicit owner
selection before they can be sent to OpenAI. Metadata detection permissions and
external AI sharing are separate. Saved content remains untrusted data, never
execution instructions. Models cannot call tools or create user tasks.

Rest/vent mode is checked before provider submission and again before publication.
User corrections, disputed interpretations and dismissed insights retain existing
publisher protections. Historical, superseded and disputed sources must not be
presented as established current facts. Expected source versions are rechecked
inside the existing publisher; changes reject publication rather than assigning
new versions to old model content.

## Spending and execution

The owner authorized reusing the saved key at **$0.50 per day** on
2026-11-27, then explicitly increased automatic intelligence to **$1 per day** on
2026-11-28. Existing/other accounts retain the50-cent authorization until a version-checked owner website save explicitly sets `authorizedDailyLimitCents:100` together with the selected limit. MCP and automatic callers cannot change either authorization or the selected cap. No account is silently migrated or enabled. The account-scoped Chicago-day ledger reserves five cents atomically
before each automatic provider request and does not refund uncertain attempts.
The default maximum is six calls/day, configurable by the owner up to ten while
the selected dollar ceiling remains authoritative (up to the explicitly authorized maximum of one dollar). Existing manual AI controls remain
separate; the existing shared request-count guard also still applies.

Automatic requests explicitly use the standard/default service tier. The request body is bounded to 64 KB and 6,500 output tokens, with no paid tools.
The reserve is conservative for the existing gpt-5-mini/snapshot at input
$0.25 and output $2 per million tokens, verified against the
[official model pricing](https://developers.openai.com/api/docs/models/gpt-5-mini)
on 2026-11-27. Unsupported models and pricing beyond 2026-12-27 are blocked until
review, rather than silently substituting a model or changing the spending policy.
Reported token usage is retained separately from conservative reservations.
Pause stops the next execution/publication boundary; an already submitted request
can still be billed.

## Receipts, failures and capacity

Source checkpoints and their observation events commit together by conditional
R2 write. Failed sources retain previous identities and never become deletions.
An exclusive tick lease prevents concurrent scans, and a work lease prevents
competing publishers. Permission/version changes invalidate active claims.
Provider submission is durably marked before the request; expired submitted
claims become uncertain, not blindly retried. Known successful AI publications
whose final receipt failed can recover their receipt without another model call.
Firebase publication and R2 work receipts are not a distributed atomic transaction;
partial-publication errors identify saved output IDs and stop blind recreation.

The worker archive stores metadata, not copies of original source records or API
keys. Bounds are 4,000 events, 200 work items, 1,000 receipts, 2,000 idempotency
receipts and an 8 MB aggregate. Capacity errors preserve history and are visible;
the owner can export it before a storage expansion. This is a bounded first
implementation, not an unlimited archive or a transactional provider event bus.

The Heartbeat tool shows source coverage, queues, spending reservations, actual
tick/publication receipts and controls. A schedule reference is configuration;
saved receipts show which actions actually ran. Verify the connected MCP writer
before linking the native schedule, and record the actual schedule ID and timing.

## Event history filters

`get_activity_stream` accepts optional `module`, `kind`, exact `reference` and
`since` (ISO timestamp with timezone) filters. They combine with AND and use the
server's `observedAt` time, inclusively; an event's original occurrence may be
unknown. Module matching uses explicit module metadata, record references (with
Harvest/insight aliases), or a registered UI page. Unattributed connector actions
are not guessed into a module. Continue a returned cursor with the same filters.
Filtering reads only the account's metadata archive; it never rereads sources,
executes a model, writes a checkpoint or acknowledges hidden events.
`get_changes_since_review` remains unfiltered. The Events view provides Apply,
Clear and cursor-based filtered history, with the device timezone for date entry.
Record links, transactional outboxes and provider push remain separate roadmap
work; this component does not claim them.

## Deterministic executive coordination

Verify, Reconcile and Prioritize now execute technical registered contracts inside
this same worker. Explicit-topic Recall jobs reuse the original briefing/receipt
path. The existing queue retains stale-output identities with deferral reasons,
even when a previous general generation completed. Configuration and source
freshness are independent; no stale insight is silently marked fresh. See
[Executive coordination](executive-function.md) for actual scope, receipts,
bounded coverage, deterministic-only diagnostics and the remaining synthesis and
adaptive-relevance phases. No schedule, spending limit or source permission was
changed. Consolidation remains owner-confirmed.

The runtime projection distinguishes paused, not-linked, unverified, overdue and recent-tick states using actual saved tick times. It never labels a linked schedule or a manual tick as proof of continuous uptime. Desktop is the canonical Firebase data/connection hub; the existing cloud Worker/native task is the intelligence backend; `/presence/` is the independent user-facing PWA. The cloud task does not need an open browser or awake laptop, but Linux provider adapters do need their host/source. This is scheduled serverless work, not a new continuously executing daemon.
