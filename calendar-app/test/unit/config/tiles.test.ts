import { describe, expect, it } from 'vitest'
import { load, loadError, minimalConfig } from './helpers'

// The `tiles` block (issue 73): small cards showing Home Assistant entities.

type Raw = ReturnType<typeof minimalConfig>

const HA = { url: 'http://homeassistant.local:8123', token: 'secret-token' }

function withTiles(change: (config: Raw) => void = () => {}): Raw {
  const config = minimalConfig()
  config.homeassistant = HA
  config.tiles = { items: [{ id: 'outside', label: 'Outside', entity_id: 'sensor.outside_temperature' }] }
  change(config)
  return config
}

async function messageFor(change: (config: Raw) => void): Promise<string> {
  return (await loadError({ config: withTiles(change) })).message
}

describe('tiles', () => {
  it('is left out by default', async () => {
    const { config } = await load({ config: minimalConfig() })

    expect(config.tiles).toBeUndefined()
  })

  it('polls every minute and goes stale after a quarter of an hour unless told otherwise', async () => {
    const { config } = await load({ config: withTiles() })

    expect(config.tiles).toEqual({
      items: [{ id: 'outside', label: 'Outside', entity_id: 'sensor.outside_temperature', size: 'm', conditions: [] }],
      poll_seconds: 60,
      stale_seconds: 900,
    })
  })

  it('may be just the list of tiles', async () => {
    const { config } = await load({ config: withTiles((c) => {
      c.tiles = [{ id: 'bins', label: 'Bins', icon: '🗑️', entity_id: 'sensor.next_bin_collection' }]
    }) })

    expect(config.tiles?.items.map(tile => tile.id)).toEqual(['bins'])
    expect(config.tiles?.poll_seconds).toBe(60)
  })

  it('takes tiles with icons, tints, sizes, conditions and displays', async () => {
    const { config } = await load({ config: withTiles((c) => {
      c.displays.push({ id: 'kitchen', name: 'Kitchen' })
      c.tiles = {
        items: [
          { id: 'outside', label: 'Outside', entity_id: 'sensor.outside_temperature', icon: 'thermometer', colour: '#6F9CCB', size: 'l', decimals: 1 },
          {
            id: 'washing',
            label: 'Washing',
            entity_id: 'sensor.washing_machine_state',
            displays: ['kitchen'],
            states: { on: 'Running' },
            conditions: [{ type: 'state', not: ['off', 'idle'] }, { type: 'time', after: '07:00', before: '22:00', weekdays: ['sat', 'sun'] }],
          },
        ],
        poll_seconds: 5,
        stale_seconds: 60,
      }
    }) })

    expect(config.tiles?.items[0]).toMatchObject({ icon: 'thermometer', colour: '#6F9CCB', size: 'l', decimals: 1 })
    expect(config.tiles?.items[1]).toMatchObject({ displays: ['kitchen'], conditions: [{ type: 'state', not: ['off', 'idle'] }, { type: 'time', weekdays: ['sat', 'sun'] }] })
    expect(config.tiles?.poll_seconds).toBe(5)
    expect(config.tiles?.stale_seconds).toBe(60)
  })

  it('needs the homeassistant block', async () => {
    const config = withTiles()
    delete config.homeassistant
    const message = (await loadError({ config })).message

    expect(message).toContain('tiles: reads Home Assistant entities')
    expect(message).toContain('"homeassistant" block')
  })

  it('needs at least one tile', async () => {
    expect(await messageFor((c) => { c.tiles = { items: [] } })).toContain('tiles.items: must list at least one tile')
  })

  it('refuses a duplicate id', async () => {
    const message = await messageFor((c) => { c.tiles.items.push({ id: 'outside', label: 'Again', entity_id: 'sensor.other' }) })

    expect(message).toContain('tiles.items[1].id: duplicate id "outside" (also used by tiles.items[0])')
  })

  it('refuses an unknown display', async () => {
    const message = await messageFor((c) => { c.tiles.items[0].displays = ['garage'] })

    expect(message).toContain('tiles.items[0].displays[0]: unknown display "garage"')
  })

  it('refuses an icon that is neither an emoji nor a named one', async () => {
    const message = await messageFor((c) => { c.tiles.items[0].icon = 'mdi:thermometer' })

    expect(message).toContain('tiles.items[0].icon: must be a single emoji or one of')
  })

  it('refuses a condition with nothing to check', async () => {
    const message = await messageFor((c) => { c.tiles.items[0].conditions = [{ type: 'numeric' }] })

    expect(message).toContain('tiles.items[0].conditions[0]: must have "above" or "below" (or both)')
  })

  it('refuses a field it does not know', async () => {
    const message = await messageFor((c) => { c.tiles.items[0].hide_when = ['off'] })

    expect(message).toContain('hide_when')
  })

  it.each([
    ['poll_seconds', 4],
    ['stale_seconds', 59],
    ['poll_seconds', 30.5],
  ])('refuses %s of %j', async (key, value) => {
    const message = await messageFor((c) => { c.tiles[key] = value })

    expect(message).toContain(`tiles.${key}`)
  })
})
