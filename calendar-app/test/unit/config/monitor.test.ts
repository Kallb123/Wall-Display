import { describe, expect, it } from 'vitest'
import { load, loadError, minimalConfig } from './helpers'

// A display's `monitor` block: the Home Assistant media player that is its monitor.

type Raw = ReturnType<typeof minimalConfig>

const HA = { url: 'http://homeassistant.local:8123', token: 'secret-token' }
const MONITOR = { entity_id: 'media_player.kitchen_monitor', wall_source: 'HDMI' }

function withMonitor(change: (config: Raw) => void = () => {}): Raw {
  const config = minimalConfig()
  config.homeassistant = HA
  config.displays[0].monitor = { ...MONITOR }
  change(config)
  return config
}

async function messageFor(change: (config: Raw) => void): Promise<string> {
  return (await loadError({ config: withMonitor(change) })).message
}

describe('monitor', () => {
  it('is left out by default', async () => {
    const { config } = await load({ config: minimalConfig() })

    expect(config.displays[0]!.monitor).toBeUndefined()
  })

  it('leaves power off and tracks the input unless told otherwise', async () => {
    const { config } = await load({ config: withMonitor() })

    expect(config.displays[0]!.monitor).toEqual({ ...MONITOR, power: false, track_input: true })
  })

  it('takes power and track_input', async () => {
    const { config } = await load({ config: withMonitor((c) => { Object.assign(c.displays[0].monitor, { power: true, track_input: false, wall_source: ' HDMI1 ' }) }) })

    expect(config.displays[0]!.monitor).toEqual({ entity_id: MONITOR.entity_id, wall_source: 'HDMI1', power: true, track_input: false })
  })

  it('needs the homeassistant block', async () => {
    const config = withMonitor()
    delete config.homeassistant
    const message = (await loadError({ config })).message

    expect(message).toContain('displays[0].monitor: controls a Home Assistant media player')
    expect(message).toContain('"homeassistant" block')
  })

  it('needs an entity id and a wall source', async () => {
    expect(await messageFor((c) => { delete c.displays[0].monitor.entity_id })).toContain('displays[0].monitor.entity_id')
    expect(await messageFor((c) => { delete c.displays[0].monitor.wall_source })).toContain('displays[0].monitor.wall_source')
    expect(await messageFor((c) => { c.displays[0].monitor.wall_source = '  ' })).toContain('displays[0].monitor.wall_source: must not be empty')
  })

  it.each(['sensor.kitchen_monitor', 'media_player.', 'kitchen_monitor', 'media_player.Kitchen'])('does not take the entity id %j', async (id) => {
    expect(await messageFor((c) => { c.displays[0].monitor.entity_id = id })).toContain('must be a media_player entity id like "media_player.kitchen_monitor"')
  })

  it('does not take power or track_input that is not true or false, or another key', async () => {
    expect(await messageFor((c) => { c.displays[0].monitor.power = 'yes' })).toContain('displays[0].monitor.power: must be true or false')
    expect(await messageFor((c) => { c.displays[0].monitor.track_input = 1 })).toContain('displays[0].monitor.track_input: must be true or false')
    expect(await messageFor((c) => { c.displays[0].monitor.volume = 3 })).toContain('displays[0].monitor')
  })
})
