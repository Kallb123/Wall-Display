/**
 * Whether two values would mean the same thing once sent as JSON: objects are
 * compared key by key whatever order their keys are in, a key holding
 * `undefined` counts as missing (JSON leaves it out), and arrays are compared
 * in order.
 *
 * The editors use it to know whether a draft has anything to save. Comparing
 * `JSON.stringify` texts is not enough: the server answers with the keys in its
 * schema's order, so a draft whose keys were added in another order would never
 * match what was saved, and would say "Unsaved changes" straight after a save.
 */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => sameJson(item, b[index]))
  }
  const x = a as Record<string, unknown>
  const y = b as Record<string, unknown>
  const keys = Object.keys(x).filter(key => x[key] !== undefined)
  return keys.length === Object.keys(y).filter(key => y[key] !== undefined).length && keys.every(key => sameJson(x[key], y[key]))
}
