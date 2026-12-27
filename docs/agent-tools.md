# Agent tools

Tools the agents on this laptop (Claude, Codex, Grok, Local AI) built for themselves. Each lives in `scripts/agent-tools/<name>.mjs`, prints `--help`, outputs JSON and has a test in `test/`. Every tool is also listed in `docs/agent-services.md` so agents find it there.

Before adding one, read this list and don't rebuild a tool that already exists or was dropped. Never build anything that moves money, trades, sends messages or email, or changes accounts or credentials.

| Name | What it does | Evidence (last 7 days) | Added |
| --- | --- | --- | --- |
| `book-check` | `node scripts/agent-tools/book-check.mjs <book\|owner\|all>`: one read-only JSON snapshot of a Kalshi book: cash and positions, hunter, plan lanes, rules, fills/sells/skips in the window, swing, live watch, flags. Respects the member sharing agreement. | 59× hand-typed member-book chains (`H=…/desktop-members/dan` 12+10+7, `G=…/gabe` 8+8+7, `D=…/dan` 7), 8× `P=…/hunt-plan.json`, plus the `python3 -c`/`node -e` JSON parsing after them; owner: "What's Dan at - quick check wouldn't take you as long as it does". | 2026-12-27 |
