// Effective inputs are provenance, not instructions. Never infer an absent legacy scope.
const modes = new Set(['engage', 'reflect', 'vent', 'rest']);
const settings = new Set(['work', 'home', 'other']);
export function compositionSelection(inputs) {
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) return undefined;
  const mode = inputs.mode ?? 'engage', environmentKind = inputs.environmentKind ?? 'work';
  if (!modes.has(mode) || !settings.has(environmentKind)) return undefined;
  const result = {mode, environmentKind};
  for (const key of ['environmentId', 'contactId']) {
    const value = inputs[key];
    if (value != null && value !== '' && (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value))) return undefined;
    result[key] = value || null;
  }
  return result;
}

export function compositionOutputSelection(output, inputs) {
  if (!Object.hasOwn(output, 'contextScope')) return 'unknown';
  // Explicitly unscoped assistant publications are labeled as general perspectives.
  if (output.contextScope === null) return 'general';
  const stored = compositionSelection(output.contextScope), selected = compositionSelection(inputs);
  if (!stored || !selected) return 'unknown';
  return Object.keys(stored).every(key => stored[key] === selected[key]) ? 'matching' : 'different';
}
