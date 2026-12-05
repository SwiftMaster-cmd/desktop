// Specs the way agents would write them, for five very different domains. Used by tests and the browser harness.
const d = (n, base = "2026-11-20") => { const t = new Date(base + "T12:00:00"); t.setDate(t.getDate() + n); return t.toISOString().slice(0, 10); };
const days = (vals, base) => vals.map((v, i) => [d(i, base), v]);

export const finance = {
  title: "Spending", subtitle: "Dec 1–5",
  source: { name: "OnePay", syncedAt: "2026-12-05T07:40:00", period: "this week", staleAfterH: 24 },
  insight: { text: "You've used $98 of your $125 weekly limit with two days left.", tone: "warn", metric: "week" },
  metrics: [
    { id: "week", label: "This week", unit: "$", value: 98.4, goal: { target: 125, label: "limit" }, tone: "warn" },
    { id: "day", label: "Today", unit: "$", value: 11.25, goal: { target: 18, label: "daily" } },
    { id: "gas", label: "Gas, month to date", unit: "$", value: 142, goal: { target: 200, label: "cap" } },
    { id: "food", label: "Food, month to date", unit: "$", value: 318.6, goal: { target: 400, label: "cap" }, tone: "warn" },
    { id: "daily", label: "Daily spend", unit: "$", agg: "count", series: days([22, 9.5, 31, 14, null, 11.25], "2026-11-30") },
    { id: "bets", label: "Betting", unit: "$", value: 0, goal: { target: 0 }, viz: "card", tone: "ok", note: "Cap is $0 until Dec 17." },
  ],
  sections: [
    { type: "bars", title: "By category", sort: true, items: [{ label: "Food", value: 318.6 }, { label: "Gas", value: 142 }, { label: "Bills", value: 700 }, { label: "Vaping", value: 60 }], unit: "$" },
    { type: "table", title: "Recent charges", head: ["Date", "Merchant", "Amount"], rows: [["Dec 5", "Shell", "$41.20"], ["Dec 4", "Walmart", "$63.10"], ["Dec 3", "Doritos Protein", "$6.49"]] },
  ],
};

export const dev = {
  title: "Development activity", subtitle: "Last 14 days",
  source: { name: "git log · desktop repo", syncedAt: "2026-12-05T09:30:00", period: "14 days" },
  insight: { text: "Commits tripled this week, all in the chat renderer.", tone: "ok", metric: "commits" },
  metrics: [
    { id: "commits", label: "Commits", unit: "", agg: "count", good: "up", series: days([2, 0, 3, 4, 1, 0, 0, 5, 8, 6, 9, 4, 7, 11]) },
    { id: "files", label: "Files changed", unit: "files", agg: "count", series: days([5, 0, 9, 14, 3, 0, 0, 12, 22, 18, 25, 9, 17, 30]) },
    { id: "tests", label: "Tests passing", unit: "", value: 387, kind: "node --test" },
    { id: "open", label: "Open branches", unit: "", value: 3 },
    { id: "ci", label: "Last CI run", value: null, note: "No CI configured." },
  ],
  sections: [{ type: "timeline", title: "Recent commits", open: true, items: [{ when: "9:30 am", title: "Visualization engine", detail: "ct-viz.mjs + tests", tone: "ok" }, { when: "Yesterday", title: "Notification tap loads chat" }, { when: "Dec 3", title: "Health daily notes & weekly review" }] }],
};

export const agents = {
  title: "Agent performance", subtitle: "Claude vs Codex",
  source: { name: "task ledger", syncedAt: "2026-12-05T09:50:00", period: "7 days" },
  insight: { text: "Claude finishes 91% of tasks; Codex is faster but fails more often.", tone: "info", metric: "claude-rate" },
  metrics: [
    { id: "claude-rate", label: "Claude success", unit: "%", series: days([88, 90, 85, 92, 94, 91, 91]), good: "up" },
    { id: "codex-rate", label: "Codex success", unit: "%", series: days([80, 78, 84, 79, 81, 77, 82]), good: "up" },
    { id: "claude-lat", label: "Claude median time", unit: "min", series: days([6.2, 5.8, 7.1, 6.0, 5.5, 5.9, 6.1]), good: "down", decimals: 1 },
    { id: "codex-lat", label: "Codex median time", unit: "min", series: days([3.1, 2.9, 3.4, 3.0, 3.2, 2.8, 3.1]), good: "down", decimals: 1 },
    { id: "tasks", label: "Tasks this week", unit: "", value: 64 },
  ],
  sections: [{ type: "compare", title: "Which for what", open: true, options: [{ name: "Claude", recommended: true, summary: "Multi-file changes and review", metrics: [["Success", "91%"], ["Median", "6.1 min"]], pros: ["Fewer retries", "Better with context"], cons: ["Slower"] }, { name: "Codex", summary: "Quick, contained edits", metrics: [["Success", "82%"], ["Median", "3.1 min"]], pros: ["2× faster"], cons: ["More retries"] }] }],
};

export const project = {
  title: "Together Chat renderer", subtitle: "Milestone 3 of 5",
  source: { name: "planning ledger", syncedAt: "2026-12-05T09:00:00", period: "since Nov 24" },
  insight: { text: "Three of five milestones are done; the shared registry is the blocker.", tone: "warn", metric: "overall" },
  metrics: [
    { id: "overall", label: "Overall", unit: "%", value: 62, goal: { target: 100 } },
    { id: "m1", label: "Schema", unit: "%", value: 100, goal: { target: 100 }, tone: "ok" },
    { id: "m2", label: "Renderer", unit: "%", value: 85, goal: { target: 100 } },
    { id: "m3", label: "Registry", unit: "%", value: 30, goal: { target: 100 }, tone: "warn" },
    { id: "days", label: "Days left", unit: "days", value: 6 },
  ],
  sections: [{ type: "timeline", title: "Milestones", open: true, items: [{ when: "Nov 26", title: "Schema agreed", tone: "ok" }, { when: "Dec 4", title: "Renderer first pass", tone: "ok" }, { when: "Dec 8", title: "Shared registry", tone: "warn", detail: "Blocked on adapter contracts." }, { when: "Dec 11", title: "All agents emit viz" }] }],
};

export const system = {
  title: "Laptop", subtitle: "Live",
  source: { name: "system report", syncedAt: "2026-12-05T10:00:00", period: "last 24 h", staleAfterH: 1 },
  insight: { text: "Memory is steady at 71%; CPU spiked twice overnight.", tone: "info", metric: "cpu" },
  metrics: [
    { id: "cpu", label: "CPU", unit: "%", series: [["00:00", 12], ["04:00", 64], ["08:00", 18], ["12:00", 71], ["16:00", 22], ["20:00", 15]], good: "down" },
    { id: "mem", label: "Memory", unit: "%", series: [["00:00", 69], ["04:00", 70], ["08:00", 71], ["12:00", 71], ["16:00", 72], ["20:00", 71]] },
    { id: "disk", label: "Disk used", unit: "%", value: 58, goal: { target: 100 } },
    { id: "up", label: "Uptime", unit: "days", value: 12.4, decimals: 1 },
    { id: "batt", label: "Battery", unit: "%", value: null },
  ],
};
