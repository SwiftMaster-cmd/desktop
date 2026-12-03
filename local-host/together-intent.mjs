// Only a complete owner imperative authorizes execution of the current plan.
// Keep this grammar deliberately small: discussion, examples, questions and extra
// clauses must continue through planning rather than accidentally starting work.
const OBJECT = String.raw`(?:(?:the|our|current|this|these|all)\s+)?(?:(?:current|shared|open)\s+)?(?:plan|tasks?|work|update(?:\s+request)?|request|brief|fix|need\s+for\s+(?:an?\s+)?update)|it|this|these`;
const DESTINATION = String.raw`(?:the\s+)?(?:(development|dev)(?:\s+queue)?|@?(codex|claude))`;
const END = String.raw`(?:\s+(?:now|please|for\s+execution|to\s+execute|to\s+implement))?[.!]?`;
const DIRECT = new RegExp(String.raw`^(?:please\s+)?(?:send|submit|queue|hand\s+off|handoff)(?:\s+(?:${OBJECT}))?\s+to\s+${DESTINATION}${END}$`, 'i');
const HAND_OFF = new RegExp(String.raw`^(?:please\s+)?hand\s+(?:${OBJECT})\s+off\s+to\s+${DESTINATION}${END}$`, 'i');

export function parseHandoffIntent(prompt) {
  if (typeof prompt !== 'string') return null;
  // Do not flatten paragraphs into an imperative; they may contain qualifications.
  const text = prompt.trim();
  if (!text || /[\r\n]/.test(text)) return null;
  if(/^send, integrate and push[.!]?$/i.test(text))return {agent:null,release:{integrate:true,push:true}};
  const match = DIRECT.exec(text) ?? HAND_OFF.exec(text);
  return match ? { agent: match[2]?.toLowerCase() ?? null } : null;
}
