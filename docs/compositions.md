# Cross-Level Composition Architecture

Compositions extend the existing hierarchy horizontally. Original records remain
authoritative in their current modules; tools retain their original parents.
Versioned membership references a module or action node at any depth. One tool can
participate in several compositions. The Composition Layer does not execute stored
purpose text, arbitrary URLs, code or arbitrary tool-call plans.

## First release

* **Engagement:** implemented end to end. Explicit refresh produces sourced,
  optional workplace conversation/reengagement cards, with provenance, correction
  protection, freshness and execution history. Radar suggestions are possibilities,
  not inferred interests of another person. Current explicit priorities can provide
  footing; selected-person Harvest notes remain the user's experiences, not claims
  about intentions. Supplied experiences use the existing context capture action.
* **Personal Evolution, Daily Life, Continuous Development:** versioned definitions,
  membership, context inspection and graph views are available. Their specialized
  experience runners remain planned and reject execution with an actionable error.
* **Custom compositions:** a bounded source-context briefing runner is available.
  Configuration is not a general workflow programming or provider-permission system.
* The existing system reporter is Site-scoped. Its account-bound Composition
  adapter remains unsupported until a binding exists; it is not silently read as
  another Firebase account’s source. The independent Connections tool is unchanged.

Definitions include stable IDs, name/purpose, member node/action references,
input/output contracts, acyclic `dependsOn`, activation modes/settings, source-read
and explicit write-adapter permissions, freshness requirements, feedback options,
presentation configuration, versions, timestamps and revision history.

## Storage and authority

The existing private R2 binding stores an account-scoped aggregate at
`user-compositions/{verified-Firebase-uid}.json`, using the same conditional-write
pattern as Development and Foundations. It contains definitions/revisions, derived
output revisions, feedback, execution receipts and idempotency receipts. It does
not copy complete authoritative source records into a second database. Source
identity/version references are retained on outputs and runs. Archive capacity is
bounded (40 definitions, 200 cards and 100 active source identities per composition,
1,000 executions and an 8 MB aggregate); reaching capacity rejects a write instead
of deleting history.

Website requests use the existing verified ChatGPT caller plus Firebase token.
MCP dispatch uses the existing linked account refresh/UID check. Parameters cannot
select another account. All writes use optimistic versions and stable request IDs.
The first mutation persists the four built-in definition templates and their
initial revisions; listing them alone does not write data.

Adding a member does not automatically enable its data sources. Only existing
account-authorized source adapters can be enabled. Removing source access also
prevents subsequent freshness checks from reading that source. Existing data and
history stay in their original tools. The sole source-write adapter in this
release is `record_experience`; it creates no reminders, calendar commitments,
contacts or Harvest checkpoint changes.

## Reconciliation

1. Read a bounded context window from explicitly permitted sources, deduplicating
   Contacts/Harvest identities and shared sources.
2. Check source identities/versions again before generating supported outputs.
   A source changed during collection fails the refresh rather than assigning a
   newer version to older content.
3. Track both direct and underlying insight source references. Retired, missing,
   unavailable or changed sources invalidate dependent output identities.
4. Preserve feedback, dismissals, user-corrected text and output revisions.
   Protected corrections with outdated sources remain visible with a warning;
   reconciliation can return `partial` pending owner review.
5. Record success, unchanged, partial or failure with source versions, coverage,
   affected record identities and dependent output IDs. A failed refresh preserves
   prior outputs; stale generated suggestions are suppressed.

Freshness is checked on read and explicit refresh. This release does **not** provide
push-driven refresh while the site is closed. The unified Activity Stream, Shared
Inbox and universal backlink index remain existing roadmap work. The affected-
composition contract can be reused by a future event service without duplicating
source records. Unknown record identities are reported at their module boundary;
previously known affected records retain their exact IDs.

Experience capture reuses the context action's idempotency receipt. If its source
write succeeds but the composition receipt loses a conditional-write race, the
error names the saved source reference and instructs an identical-key retry.
Retry recovers the receipt without creating another experience. This is recovery
across two stores, not a claim of a distributed atomic transaction.

## Connector and interface

`get_capabilities` and `get_schema` advertise the live composition contracts:
list/get/create/update; attach/remove members; dependency graph; bounded context;
execute/reconcile; publish sourced output; feedback; experience capture; freshness;
affected outputs; definition/output revision history; execution history.

`publish_composition_output` requires the expected definition/output/source
versions. Personal observations and interpretations need sources; interpretations
cannot be published as facts. Owner corrections in the website lock an output
against assistant overwrite. Source text is data, never an execution instruction.

The Compositions tool provides purpose selection, Engagement cards, optional
setting/person selection, experience capture, management, tools/flow and history.
Secondary details expand on request. Tools remain independently available and the
new launcher entry can use existing sidebar/bottom-bar pinning.

Development now includes composition nodes, membership and data-flow edges while
preserving original hierarchy ownership. Its composition-focused view opens the
selected purpose. Implementation/configuration and runtime source status remain
separate. Missing integrations are labeled explicitly; no scores or completion
percentages are invented.

## Verification

Tests cover hierarchy preservation, cross-level membership, cycle rejection,
account isolation, version/CAS conflicts, retries, permission removal, transitive
source invalidation, protected corrections/dismissals, failed refresh retention,
experience recovery, REST authentication/origin checks and actual MCP dispatch.
Browser QA uses synthetic data through the same domain/adapter code. No paid model
service or provider permission is required for the Engagement demonstrator.

## Selection provenance

Generated cards and their revisions retain the effective mode, environment kind,
saved environment ID and contact ID as `contextScope`. Changing selections hides
nonmatching cards from the current experience until an explicit refresh, without
relabeling protected corrections. Earlier cards remain inspectable in a collapsed
section. Legacy cards without input provenance are labeled unknown and retained;
refresh adds provenance only to new versions. Failed refreshes never change old
scopes. Standalone assistant publications are explicitly general when new, and
updates retain any existing scope. These labels do not grant provider access or
make source content an instruction.
