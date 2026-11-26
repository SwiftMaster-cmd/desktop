# Registered UI inventory

`get_ui_registry` returns code metadata for the fixed Desktop views. The launcher,
route allowlist and registry share `src/desktop-views.mjs`; new views must be
registered there and described in `src/ui-registry.mjs`.

Use a page ID such as `ui.page.context` and a component ID such as
`ui.component.context-screen` in UI development proposals. The optional `pageId`
filter accepts only published IDs. Routes are relative, fixed `/?view=…` paths;
workspace names and record IDs are excluded. Component selectors refer to actual
shell or mounted DOM IDs. Related backend actions are filtered against the live
MCP tool catalogue; inspect their inputs with `get_schema`. Associations describe
capabilities, not a promise that each browser control calls MCP directly.

The Integration tool exposes the same inventory under **UI pages & components**.
Its read-only GET endpoint is `/api/integration/ui`, with optional `pageId`.
The signed-in Firebase client forwards all three Integration metadata endpoints,
including schema queries, to the Site worker.

This inventory reads no account records, browser preferences, credentials or
session state. The existing private Site audience protects website metadata and
MCP discovery requires the existing ChatGPT caller identity. Data actions retain
their own authorization. A listed dependency does not prove a provider is
connected. Shared roots (saved items, planner, people) require the page route to
select the correct mode.

Rendered inspection, screenshot/image delivery, computed accessibility checks and
automatic UI diagnostics remain separate development work. This registry is a
foundation for those features, not evidence that they are implemented.
