// Compares two sets of measured functions and says whether the code got more
// complex. scripts/complexity.mjs does the measuring.

/**
 * @typedef {{ file: string, line: number, names: string[], cognitive: number, cyclomatic: number }} Fn
 *   A function, with the names of the ones it is inside before its own.
 * @typedef {{ before: Fn | null, after: Fn | null }} Pair
 */

/** What a function may score before it is too complex: SonarSource's and ESLint's own defaults. */
export const LIMITS = { cognitive: 15, cyclomatic: 20 }
/** How many points a function that is already over a limit has to gain to count. One more `if` in a long list is let by. */
export const GROWTH = 3
/** How many cognitive points a change may add to the functions that were already there, all together. */
export const SPREAD = 15

/** What the pull request comment starts with, so the workflow can find it again and update it. */
export const MARKER = '<!-- complexity-report -->'
const ROWS = 10
const MEASURES = /** @type {const} */ (['cognitive', 'cyclomatic'])

const isUnnamed = name => /callback$|^anonymous function$/.test(name)

/** Ways to recognise a function, surest first. A null key matches nothing. */
const KEYS = [
  // Not touched, even if others of the same name were added around it.
  fn => [fn.file, ...fn.names, fn.cognitive, fn.cyclomatic],
  fn => [fn.file, ...fn.names],
  // Moved to another file.
  fn => isUnnamed(fn.names[0]) ? null : fn.names,
  // Moved in or out of another function.
  fn => isUnnamed(fn.names.at(-1)) ? null : [fn.names.at(-1)],
]

/**
 * Pairs each function with itself before the change.
 * @param {Fn[]} before
 * @param {Fn[]} after
 * @returns {Pair[]}
 */
export function pairUp(before, after) {
  const pairs = []
  for (const keyOf of KEYS) {
    const old = Map.groupBy(before, fn => JSON.stringify(keyOf(fn)))
    const used = new Set()
    after = after.filter((fn) => {
      const match = keyOf(fn) && old.get(JSON.stringify(keyOf(fn)))?.shift()
      if (!match) return true
      used.add(match)
      pairs.push({ before: match, after: fn })
      return false
    })
    before = before.filter(fn => !used.has(fn))
  }
  return [...pairs, ...before.map(fn => ({ before: fn, after: null })), ...after.map(fn => ({ before: null, after: fn }))]
}

const gain = (pair, measure) => (pair.after?.[measure] ?? 0) - (pair.before?.[measure] ?? 0)
const sum = (items, of) => items.reduce((total, item) => total + of(item), 0)
const excess = fn => sum(MEASURES, measure => Math.max(0, (fn?.[measure] ?? 0) - LIMITS[measure]))

/** Whether a function went over a limit, or was over it and got clearly worse. */
function isTooComplex(pair) {
  return MEASURES.some((measure) => {
    const was = pair.before?.[measure] ?? 0
    const now = pair.after?.[measure] ?? 0
    return now > LIMITS[measure] && (was <= LIMITS[measure] || now - was >= GROWTH)
  })
}

/**
 * @param {Fn[]} before
 * @param {Fn[]} after
 */
export function compare(before, after) {
  const pairs = pairUp(before, after)
  const worse = pairs.filter(isTooComplex)
  const spread = sum(pairs.filter(pair => pair.before && pair.after), pair => gain(pair, 'cognitive'))
  // Splitting one very complex function into two that are still over the limit is a step the right way.
  const isUntangled = sum(pairs, pair => excess(pair.after) - excess(pair.before)) < 0
  return {
    pairs,
    worse,
    spread,
    total: sum(pairs, pair => gain(pair, 'cognitive')),
    isMoreComplex: !isUntangled && (worse.length > 0 || spread > SPREAD),
  }
}

/** Source text as inline code in a table cell. */
function code(text) {
  const line = text.replace(/\s+/g, ' ').replaceAll('`', '\'').replaceAll('|', '\\|')
  return `\`${line.length > 80 ? `${line.slice(0, 79)}…` : line}\``
}

const signed = value => value > 0 ? `+${value}` : `${value}`

function score(pair, measure) {
  const was = pair.before?.[measure]
  const now = pair.after?.[measure]
  const over = now > LIMITS[measure] ? ' ⚠️' : ''
  if (was === undefined) return `new: ${now}${over}`
  if (now === undefined) return `${was}, removed`
  return was === now ? `${now}${over}` : `${was} → ${now}${over}`
}

function table(pairs) {
  const size = pair => Math.max(...MEASURES.map(measure => Math.abs(gain(pair, measure))))
  const rows = pairs.toSorted((a, b) => size(b) - size(a)).slice(0, ROWS).map((pair) => {
    const fn = pair.after ?? pair.before
    return `| ${code(fn.names.join(' › '))}<br>${code(`${fn.file}:${fn.line}`)} | ${score(pair, 'cognitive')} | ${score(pair, 'cyclomatic')} |`
  })
  const rest = pairs.length - rows.length
  return [
    `| Function | Cognitive (limit ${LIMITS.cognitive}) | Cyclomatic (limit ${LIMITS.cyclomatic}) |`,
    '| --- | --- | --- |',
    ...rows,
    ...(rest > 0 ? ['', `And ${rest} more.`] : []),
  ].join('\n')
}

function headline({ isMoreComplex, total }) {
  if (isMoreComplex) return '### ⚠️ This makes the code more complex'
  return total < 0 ? '### ✅ This makes the code simpler' : '### ✅ This keeps the code\'s complexity within the limits'
}

/**
 * The comment for a pull request, in Markdown.
 * @param {ReturnType<typeof compare>} comparison
 */
export function report(comparison) {
  const { pairs, worse, spread, total } = comparison
  const changed = pairs.filter(pair => MEASURES.some(measure => pair.before?.[measure] !== pair.after?.[measure]))
  if (changed.length === 0) return `${MARKER}\n### ✅ No change in the app code's complexity\n`

  const parts = [MARKER, headline(comparison)]
  if (worse.length > 0) {
    parts.push('These functions went over a limit, or were over it and grew. Splitting them up would help.', table(worse))
  }
  parts.push(`Cognitive complexity: **${signed(total)}** in all, of which **${signed(spread)}** is in functions that were already there${spread > SPREAD ? ` (limit +${SPREAD}) ⚠️` : ''}.`)
  const others = changed.filter(pair => !worse.includes(pair))
  if (others.length > 0) {
    parts.push(`<details><summary>Other functions whose score changed (${others.length})</summary>\n\n${table(others)}\n\n</details>`)
  }
  parts.push('<sub>Cognitive complexity is how hard a function is to follow, and nested branches cost more. Cyclomatic complexity is how many paths there are through it. Vue templates aren\'t measured. This is advice, and doesn\'t block merging. Run `pnpm complexity` to see it locally.</sub>')
  return `${parts.join('\n\n')}\n`
}
