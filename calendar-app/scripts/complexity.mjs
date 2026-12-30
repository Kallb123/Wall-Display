// Says whether a change makes the app's code more complex. CI runs it on every
// pull request (.github/workflows/complexity.yml) and posts what it prints.
//
//   pnpm complexity [base] [--out file]
//       Compares the working tree with where it left `base` (origin/main), and
//       prints a report in Markdown, or writes it to `file`. It exits 0
//       whatever the answer: it informs, it doesn't block.
//
// Each function in a changed file is scored on its own, before and after, with
// the project's own ESLint setup. Why these measures and limits:
// "Complexity" in docs/development.md.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { ESLint } from 'eslint'
import sonarjs from 'eslint-plugin-sonarjs'
import { compare, report } from './complexity-report.mjs'

const APP = fileURLToPath(new URL('..', import.meta.url))
/** The app's code. Tests and scripts aren't counted. */
const SOURCES = ['app', 'server', 'shared']
const CODE = /\.(ts|vue|js|mjs)$/

const COGNITIVE = 'sonarjs/cognitive-complexity'
const CYCLOMATIC = 'complexity'
const FUNCTIONS = 'local/functions'

function git(...args) {
  return execFileSync('git', args, { cwd: APP, encoding: 'utf8', maxBuffer: 1 << 28 })
}


/** What a function is called, such as `save` or `watch() callback`, or null. */
function ownName(node, source) {
  if (node.id) return node.id.name
  let { parent } = node
  // Look through `foo as Bar` and the like.
  while (parent?.type.startsWith('TS') && parent.expression) parent = parent.parent
  if (parent?.key) return source.getText(parent.key)
  if (parent?.type === 'VariableDeclarator') return source.getText(parent.id)
  if (parent?.type === 'AssignmentExpression') return source.getText(parent.left)
  if (parent?.type === 'CallExpression') {
    // The last part of `a.b().map(…)`, so that a change to the rest of the chain keeps the name.
    const callee = parent.callee.type === 'MemberExpression' ? parent.callee.property : parent.callee
    if (callee !== node) {
      // With the 'x' of `defineStore('x', () => …)`, to tell it from the others.
      const label = parent.arguments[0]?.type === 'Literal' ? source.getText(parent.arguments[0]) : ''
      // And with the variable of `const days = computed(() => …)`.
      const variable = parent.parent.type === 'VariableDeclarator' ? `${source.getText(parent.parent.id)} = ` : ''
      return `${variable}${source.getText(callee)}(${label}) callback`
    }
  }
  return null
}

/** An ESLint rule that reports every function there is, with its name and where it starts and ends. */
const functions = {
  create(context) {
    const source = context.sourceCode
    const names = []
    const enter = (node) => {
      names.push(ownName(node, source) ?? 'anonymous function')
      // A method's name is outside its function node, and the other rules report there.
      const outer = node.parent?.value === node ? node.parent : node
      context.report({
        loc: { start: outer.loc.start, end: node.loc.end },
        message: JSON.stringify(names),
      })
    }
    return {
      ':function': enter,
      ':function:exit': () => names.pop(),
    }
  },
}

const eslint = new ESLint({
  cwd: APP,
  allowInlineConfig: false,
  ruleFilter: ({ ruleId }) => [COGNITIVE, CYCLOMATIC, FUNCTIONS].includes(ruleId),
  overrideConfig: {
    plugins: { sonarjs, local: { rules: { functions } } },
    // A limit of 0 has them report every function's score.
    rules: { [COGNITIVE]: ['error', 0], [CYCLOMATIC]: ['error', 0], [FUNCTIONS]: 'error' },
  },
})

const isWithin = (at, { line, column, endLine, endColumn }) =>
  (at.line > line || (at.line === line && at.column >= column))
  && (at.line < endLine || (at.line === endLine && at.column <= endColumn))

/** Every function in a file, with its scores. */
async function measure(file, text) {
  const [result] = await eslint.lintText(text, { filePath: join(APP, file) })
  const messages = result?.messages ?? []
  const broken = messages.find(message => message.fatal)
  if (broken) throw new Error(`${file}:${broken.line}: ${broken.message}`)

  const found = messages.filter(({ ruleId }) => ruleId === FUNCTIONS)
    .map(message => ({ ...message, names: JSON.parse(message.message), cognitive: 0, cyclomatic: 1 }))
  // Outermost first, so the last one that a score is in is the function it is for.
  found.sort((a, b) => a.line - b.line || a.column - b.column || a.names.length - b.names.length)
  for (const { ruleId, message, ...at } of messages) {
    if (ruleId === FUNCTIONS) continue
    const score = Number(/complexity (?:from|of) (\d+)/i.exec(message)?.[1])
    const owner = found.findLast(fn => isWithin(at, fn))
    if (!owner || Number.isNaN(score)) throw new Error(`${file}:${at.line}: can't place "${message}"`)
    owner[ruleId === COGNITIVE ? 'cognitive' : 'cyclomatic'] = score
  }
  return found.map(({ names, line, cognitive, cyclomatic }) => ({ file, line, names, cognitive, cyclomatic }))
}

/** The files that differ from `base`, as [before, after] paths, null for one that isn't there. */
function changedFiles(base) {
  // Files git doesn't know about yet count as added.
  const added = git('ls-files', '--others', '--exclude-standard', '--', ...SOURCES).split('\n').filter(Boolean)
  const fields = git('diff', '--name-status', '-z', '--relative', '-M', base, '--', ...SOURCES).split('\0')
  const pairs = added.map(file => [null, file])
  while (fields.length > 1) {
    const status = fields.shift()
    const before = fields.shift()
    const after = status.startsWith('R') ? fields.shift() : before
    pairs.push([status === 'A' ? null : before, status === 'D' ? null : after])
  }
  return pairs.map(pair => pair.map(file => file && CODE.test(file) ? file : null)).filter(pair => pair.some(Boolean))
}

const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' } } })
const base = git('merge-base', positionals[0] ?? 'origin/main', 'HEAD').trim()

const before = []
const after = []
for (const [old, now] of changedFiles(base)) {
  // Under its new name, so that a renamed file's functions are the same functions.
  if (old) before.push(...(await measure(old, git('show', `${base}:./${old}`))).map(fn => ({ ...fn, file: now ?? old })))
  if (now) after.push(...await measure(now, readFileSync(join(APP, now), 'utf8')))
}

const text = report(compare(before, after))
if (values.out) writeFileSync(values.out, text)
else console.log(text)
