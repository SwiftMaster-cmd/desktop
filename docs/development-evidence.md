# Upgrade evidence view

Development → Upgrade evidence reads the existing account-scoped review/upgrade
snapshot. It adds no storage, provider access or policy controls. Expand a saved
run for the task scope and proposal version at start, run ID, source/base commits,
branch, reported checks, deployment receipt and evidence. The UI registry includes
`ui.component.development-evidence-panel` for this view.

Required checks come from the server's current policy metadata. A missing check
stays unreported; a failed check takes precedence over a pass for the same command.
A published label with missing required fields is visibly incomplete. Receipt
completeness does not independently verify a deployment. Links are restricted to
the existing Site's exact HTTPS origin without arbitrary paths, query strings,
fragments or embedded credentials. Other stored text is rendered as text.

Recorded spans use the saved start/finish timestamps. Active elapsed/expiry values
use the snapshot's checked time and are labeled as such. These spans include wait
time and are not measured worker CPU runtime, spending or proof of a live process.
Manual refresh retains the last loaded evidence on error. Filters distinguish
published, failed/blocked and ready-but-unpublished results. Counts describe only
the retained server window (at most 20 recent upgrades), not lifetime totals.

The existing Codex upgrades panel retains pause and owner controls. This addition
does not change authorization, policies, limits, the scheduler or lease behavior.
Prioritized queues, PR/preview receipts, screenshot comparisons and independent
approval/validation services remain separate roadmap work.
