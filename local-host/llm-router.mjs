// Local AI model router (owner, 2026-12-15: "4B and a 12B model now, with more context — split between them based on what's asked").
// Measured on the owner's AI box (warm): qwen3.5:4b ≈ 9.8 tok/s out, 140 tok/s in; gemma4:12b ≈ 4.8 tok/s out, 48 tok/s in. Only one
// fits in memory at a time, so a switch costs a reload (≈17 s for the 4B, ≈80 s for the 12B). So: the 4B stays the default (quick
// questions, tool lookups, live Kalshi wakes, room replies); the 12B takes messages that need thought — explain/plan/compare/write,
// long messages, or an explicit ask ("think", "/deep"). The deep model is used only if members.json "_owner".deep is set (owner,
// 2026-12-15: 4B only — it's faster). Each model gets one fixed context window (fastCtx/deepCtx; unset = the host's default) instead of the server's 4k.
const DEEP_WORDS = /\b(explain|why|how come|plan|strategy|compare|pros and cons|trade-?offs?|analy[sz]e|review|summari[sz]e|write|draft|rewrite|essay|letter|reason|figure out|in detail|step by step|think (it )?through|think hard|deep(ly)?|research|evaluate|should i)\b/i;
const QUICK_WORDS = /\b(price|quote|balance|status|positions?|what time|weather|remind|turn (on|off)|stop|cancel|sell|buy|how much|show me|list)\b/i;
export const estTokens = s => Math.ceil(String(s ?? '').length / 3.5);

/** Choose model + num_ctx. `cfg` = members.json "_owner" ({ model, deep?, fastCtxMax?, deepCtxMax? }). Never chooses the deep model
 *  unless one is configured. `purpose`: chat | tools | wake | room. Returns { model, numCtx, tier, why }. */
export function pickModel({ cfg = {}, text = '', messages = [], toolDefs = null, purpose = 'chat', replyTokens = 1024 } = {}) {
  const fast = String(cfg.model ?? 'qwen3.5:4b'), deep = cfg.deep ? String(cfg.deep) : null, t = String(text).trim();
  let tier = 'fast', why = 'quick question';
  if (/^\/fast\b/i.test(t)) why = 'asked for fast';
  else if (deep && /^\/deep\b/i.test(t)) { tier = 'deep'; why = 'asked for deep'; }
  else if (purpose === 'wake') why = 'live alert: speed first';
  else if (!deep) why = 'only one model set up';
  else if (QUICK_WORDS.test(t) && t.length < 200 && !DEEP_WORDS.test(t)) why = 'lookup or action';
  else if (t.length > 600) { tier = 'deep'; why = 'long message'; }
  else if (DEEP_WORDS.test(t) && purpose !== 'room') { tier = 'deep'; why = 'needs reasoning'; }
  const need = estTokens(JSON.stringify(messages)) + (toolDefs ? estTokens(JSON.stringify(toolDefs)) : 0) + replyTokens;
  // One fixed window per model: Ollama reloads a model whenever the requested num_ctx changes (≈17 s for the 4B), so sizing per
  // request would cost a reload on most messages. `need` is still reported so oversized requests show up in stats.
  const w = tier === 'deep' ? cfg.deepCtx : cfg.fastCtx, numCtx = Number(w) > 0 ? Number(w) : undefined; // unset → the host's own default
  return { model: tier === 'deep' ? deep : fast, numCtx, tier, why, needTokens: need };
}
/** Strip a leading /fast or /deep from what the model sees. */
export const stripRouteTag = s => String(s ?? '').replace(/^\/(fast|deep)\b\s*/i, '');
