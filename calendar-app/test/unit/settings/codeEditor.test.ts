import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { configAiPrompt, configCodeIssues, formatConfigCode, preferenceKeysSchema, readConfigCode, schemaWithKeys, stripCodeFence } from '../../../app/utils/codeEditor'
import { configSchema } from '../../../server/schemas/catalogue'
import { tileBodySchema } from '../../../shared/tiles'

// The Code view's pure half (issue 202): writing a body as YAML or JSON,
// reading it back (from a chat's answer too) and saying what is wrong, on
// which line.

const TILE = { label: 'Outside', entity_id: 'sensor.outside', decimals: 1, conditions: [{ type: 'numeric', below: 5 }], displays: null }

describe('formatConfigCode', () => {
  it('writes YAML that reads back as the same body, and leaves out what is undefined', () => {
    const text = formatConfigCode({ ...TILE, unit: undefined }, 'yaml')
    expect(text).toBe([
      'label: Outside',
      'entity_id: sensor.outside',
      'decimals: 1',
      'conditions:',
      '  - type: numeric',
      '    below: 5',
      'displays: null',
      '',
    ].join('\n'))
    expect(parse(text)).toEqual(TILE)
  })

  it('writes two-space JSON', () => {
    expect(formatConfigCode({ a: [1] }, 'json')).toBe('{\n  "a": [\n    1\n  ]\n}\n')
  })

  it('never folds a long line', () => {
    const greeting = 'Happy birthday '.repeat(20).trim()
    expect(formatConfigCode({ greeting }, 'yaml')).toBe(`greeting: ${greeting}\n`)
  })
})

describe('readConfigCode', () => {
  it('reads YAML and JSON alike', () => {
    expect(readConfigCode('label: Outside\ndecimals: 1\n')).toEqual({ ok: true, value: { label: 'Outside', decimals: 1 } })
    expect(readConfigCode('{ "label": "Outside", "decimals": 1 }')).toEqual({ ok: true, value: { label: 'Outside', decimals: 1 } })
  })

  it('reads an answer pasted from a chat from inside its code block', () => {
    const answer = 'Here you go:\n\n```yaml\nlabel: Bins\ndecimals: 0\n```\n\nI changed the label.'
    expect(stripCodeFence(answer)).toBe('label: Bins\ndecimals: 0')
    expect(readConfigCode(answer)).toEqual({ ok: true, value: { label: 'Bins', decimals: 0 } })
  })

  it('says what does not read, and on which line', () => {
    const read = readConfigCode('label: Outside\nentity_id: [sensor.outside\ndecimals: 1\n')
    expect(read.ok).toBe(false)
    if (!read.ok) expect(read.problem.line).toBeGreaterThanOrEqual(2)

    const twice = readConfigCode('label: Outside\nlabel: Inside\n')
    expect(twice).toMatchObject({ ok: false, problem: { line: 2 } })
    if (!twice.ok) expect(twice.problem.message).toMatch(/unique/i)
  })

  it('counts lines from the top of a pasted answer, fence and all', () => {
    const read = readConfigCode('Sure:\n```yaml\nlabel: a\nlabel: b\n```')
    expect(read).toMatchObject({ ok: false, problem: { line: 4 } })
  })

  it('says when there is nothing to read', () => {
    expect(readConfigCode('  \n')).toMatchObject({ ok: false, problem: { line: null } })
  })
})

describe('configCodeIssues', () => {
  it('passes a body the schema takes, with its defaults filled in', () => {
    const text = formatConfigCode({ label: 'Outside', entity_id: 'sensor.outside' }, 'yaml')
    const checked = configCodeIssues(tileBodySchema, parse(text), text)
    expect(checked.problems).toEqual([])
    expect(checked.data).toMatchObject({ label: 'Outside', entity_id: 'sensor.outside', conditions: [], displays: null })
  })

  it('says what the schema refuses, by path and on the line that holds it', () => {
    const text = 'label: Outside\nentity_id: not an entity\ndecimals: 9\ncolor: red\n'
    const { problems, data } = configCodeIssues(tileBodySchema, parse(text), text)
    expect(data).toBeNull()
    expect(problems).toContainEqual({ message: expect.stringMatching(/^entity_id: must be an entity id/), line: 2 })
    expect(problems).toContainEqual({ message: expect.stringMatching(/^decimals: /), line: 3 })
    expect(problems).toContainEqual({ message: 'Has no "color" setting', line: 1 })
  })

  it('finds a nested path in a list', () => {
    const text = 'label: Outside\nentity_id: sensor.outside\nconditions:\n  - type: numeric\n    below: 5\n  - type: weather\n'
    const { problems } = configCodeIssues(tileBodySchema, parse(text), text)
    expect(problems).toEqual([{ message: 'conditions.1.type: type must be "state", "numeric" or "time"', line: 6 }])
  })
})

describe('preferenceKeysSchema', () => {
  it('takes any value of a known key, and refuses a key that is not one', () => {
    const schema = preferenceKeysSchema(['theme', 'week_start'])
    expect(schema.safeParse({ theme: 'dark' }).success).toBe(true)
    expect(schema.safeParse({ them: 'dark' }).success).toBe(false)
  })
})

describe('configAiPrompt', () => {
  it('says what the thing is, gives the code and the schema, and asks for the whole thing back', () => {
    const prompt = configAiPrompt('tile', 'label: Outside\n', 'yaml', { type: 'object' })
    expect(prompt).toContain('Home Assistant tile')
    expect(prompt).toContain('```yaml\nlabel: Outside\n```')
    expect(prompt).toContain('```json\n{\n  "type": "object"\n}\n```')
    expect(prompt).toContain('Answer with the whole tile as YAML in one code block')
  })

  it('leaves the schema out when the server could not give it', () => {
    expect(configAiPrompt('schedule', '{}', 'json', null)).not.toContain('JSON Schema')
  })
})

describe('schemaWithKeys', () => {
  it('keeps only the properties named, and leaves anything else as it is', () => {
    const whole = configSchema('display_preferences')
    const some = schemaWithKeys(whole, ['schedule', 'month_return_minutes']) as { properties: object }
    expect(Object.keys(some.properties).sort()).toEqual(['month_return_minutes', 'schedule'])
    expect(schemaWithKeys({ properties: { a: {}, b: {} }, required: ['a', 'b'] }, ['b'])).toEqual({ properties: { b: {} }, required: ['b'] })
    expect(schemaWithKeys(null, ['a'])).toBeNull()
  })
})
