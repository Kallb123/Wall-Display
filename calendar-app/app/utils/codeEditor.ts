import { isMap, isSeq, parseDocument, stringify } from 'yaml'
import { z } from 'zod'
import { CONFIG_KIND_INFO } from '../../shared/config-kinds'
import { upperFirst } from './specialDayEditor'
import type { ConfigKind } from '../../shared/config-kinds'

// The Code view of the settings page's editors (issue 202), as pure functions:
// the body a form sends, written out as YAML or JSON; text read back from
// either (or from an answer pasted from a chat, code fences and all), with
// where it went wrong; what the server's schema says is wrong with it, by
// line; and the prompt "Copy for an AI" puts on the clipboard. The names start
// with `configCode` where they might clash, because Nuxt auto-imports every
// export of app/utils into one namespace.

export type CodeFormat = 'yaml' | 'json'

export const CODE_FORMATS: readonly CodeFormat[] = ['yaml', 'json']

export const CODE_FORMAT_LABELS: Record<CodeFormat, string> = { yaml: 'YAML', json: 'JSON' }

/** A value as text in the format: two-space JSON, or YAML that is never folded (so a long greeting stays on its line). Keys holding `undefined` are left out, as JSON leaves them. */
export function formatConfigCode(value: unknown, format: CodeFormat): string {
  if (format === 'json') return `${JSON.stringify(value, null, 2)}\n`
  // Through JSON first, so what is written is exactly what would be sent (no undefined, no Vue proxies).
  return stringify(JSON.parse(JSON.stringify(value ?? null)), { lineWidth: 0, aliasDuplicateObjects: false })
}

/** One thing wrong with the text: what, and the line it is on (from 1) when it can be told. */
export interface CodeProblem {
  message: string
  line: number | null
}

export type CodeRead = { ok: true, value: unknown } | { ok: false, problem: CodeProblem }

/**
 * The text without the code fence an answer from a chat comes in
 * ("```yaml … ```"), and without anything before or after the fence: the
 * first fenced block is the config.
 */
export function stripCodeFence(text: string): string {
  const fenced = /```[\w-]*[^\S\n]*\n([\s\S]*?)\n[^\S\n]*```/.exec(text)
  return fenced ? fenced[1]! : text
}

/** The line (from 1) of a character offset in `text`. */
function lineAt(text: string, offset: number): number {
  let line = 1
  for (let index = 0; index < offset && index < text.length; index++) {
    if (text[index] === '\n') line++
  }
  return line
}

/**
 * Reads YAML or JSON (JSON is YAML too, so either is read whichever format is
 * chosen). A fenced block pasted from a chat is read from inside its fence.
 */
export function readConfigCode(text: string): CodeRead {
  const source = stripCodeFence(text)
  if (source.trim() === '') return { ok: false, problem: { message: 'There is nothing here yet: type or paste the settings.', line: null } }
  const document = parseDocument(source, { prettyErrors: false, uniqueKeys: true })
  const error = document.errors[0]
  if (error) {
    const offset = source === text ? 0 : text.indexOf(source)
    const message = error.message.split('\n')[0]!.replace(/ at line \d+, column \d+:?$/, '')
    return { ok: false, problem: { message, line: lineAt(text, offset + error.pos[0]) } }
  }
  return { ok: true, value: document.toJS() }
}

/** The line (from 1) a path into the value is written on, if the text has it. */
function lineOfPath(text: string, path: readonly PropertyKey[]): number | null {
  const source = stripCodeFence(text)
  const document = parseDocument(source)
  if (document.errors.length > 0) return null
  // The deepest node the path reaches: a key that is missing points at the thing that should hold it.
  for (let length = path.length; length >= 0; length--) {
    const node = length === 0 ? document.contents : document.getIn(path.slice(0, length).map(key => typeof key === 'symbol' ? String(key) : key), true)
    const range = (node as { range?: [number, number, number] } | null | undefined)?.range
    if (range) {
      // A map or list starts on the line after its key; its key's line reads better.
      const start = (isMap(node) || isSeq(node)) && length > 0 ? keyStart(document, path.slice(0, length)) ?? range[0] : range[0]
      return lineAt(text, (source === text ? 0 : text.indexOf(source)) + start)
    }
  }
  return null
}

/** Where the key of the item at `path` starts, when its parent is a map. */
function keyStart(document: ReturnType<typeof parseDocument>, path: readonly PropertyKey[]): number | null {
  const parent = path.length === 1 ? document.contents : document.getIn(path.slice(0, -1) as unknown[], true)
  if (!isMap(parent)) return null
  const pair = parent.items.find(item => (item.key as { value?: unknown } | null)?.value === path.at(-1))
  return (pair?.key as { range?: [number, number, number] } | null)?.range?.[0] ?? null
}

/** A zod issue in words: the path it is at, then the schema's own message ("name: must not be empty"). */
function issueMessage(issue: z.core.$ZodIssue): string {
  const where = issue.path.map(String).join('.')
  const message = issue.code === 'unrecognized_keys' ? `has no ${issue.keys.map(key => `"${key}"`).join(' or ')} setting` : issue.message
  return where ? `${where}: ${message}` : upperFirst(message)
}

/** What the schema says is wrong with a value read from `text`, each on the line it is about. Empty when the value is fine. */
export function configCodeIssues(schema: z.ZodType, value: unknown, text: string): { problems: CodeProblem[], data: unknown } {
  const parsed = schema.safeParse(value)
  if (parsed.success) return { problems: [], data: parsed.data }
  const seen = new Set<string>()
  const problems: CodeProblem[] = []
  for (const issue of parsed.error.issues) {
    const message = issueMessage(issue)
    if (seen.has(message)) continue
    seen.add(message)
    problems.push({ message, line: lineOfPath(text, issue.path) })
  }
  return { problems, data: null }
}

/**
 * What "Copy for an AI" puts on the clipboard: what the thing is, the settings
 * as they are, the JSON Schema they must match (when the server gave it) and
 * how to answer, so the answer can be pasted straight back.
 */
export function configAiPrompt(kind: ConfigKind, code: string, format: CodeFormat, jsonSchema: unknown | null): string {
  const info = CONFIG_KIND_INFO[kind]
  const label = format === 'yaml' ? 'YAML' : 'JSON'
  const lines = [
    `I'm editing a ${info.title} for my wall display, a family calendar on a screen at home. ${info.description}`,
    '',
    `Change it as I ask below. Answer with the whole ${info.title} as ${label} in one code block, so I can paste it back into the app's code editor. Keep anything I don't ask you to change as it is.`,
    '',
    ...info.notes.map(note => `- ${note}`),
    ...(info.notes.length > 0 ? [''] : []),
    `The ${info.title} now:`,
    '',
    `\`\`\`${format}`,
    code.trimEnd(),
    '```',
  ]
  if (jsonSchema) {
    lines.push('', 'It must match this JSON Schema:', '', '```json', JSON.stringify(jsonSchema, null, 2), '```')
  }
  lines.push('', 'What I want changed:', '')
  return lines.join('\n')
}

/**
 * A check of a set of preferences that only knows their keys: a key that isn't
 * one is refused, and each value is left for the server to check when it is
 * saved (its checks are the config's, which the page doesn't load).
 */
export function preferenceKeysSchema(keys: readonly string[]): z.ZodType {
  return z.strictObject(Object.fromEntries(keys.map(key => [key, z.unknown().optional()])))
}

/** A JSON Schema of an object with only these of its properties, for an editor of some of a kind's settings. Anything else is left as it is. */
export function schemaWithKeys(schema: unknown, keys: readonly string[]): unknown {
  if (typeof schema !== 'object' || schema === null) return schema
  const { properties, required } = schema as { properties?: unknown, required?: unknown }
  if (typeof properties !== 'object' || properties === null) return schema
  return {
    ...schema,
    properties: Object.fromEntries(Object.entries(properties).filter(([key]) => keys.includes(key))),
    ...(Array.isArray(required) ? { required: required.filter(key => keys.includes(key)) } : {}),
  }
}
