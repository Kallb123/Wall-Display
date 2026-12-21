import { describe, expect, it, vi } from 'vitest'
import { piOverridesOf, piSettingsForBackup, sendPiSettings } from '../../../server/backup/piSettings'
import type { PiSettingsOutcome } from '../../../server/mqtt/client'
import type { PiSettingsChange, PiSettingsState, PiSettingsStatus } from '../../../shared/piSettings'

const STATE: PiSettingsState = {
  schema: 1,
  revision: 4,
  agent_version: '0.9.0',
  editable: true,
  available: { sensors: { button: false, presence: true, light: false }, inputs: [] },
  values: { 'presence.hold_ms': 750, 'fallback.enabled': false, 'light.report_seconds': 30 },
  source: { 'presence.hold_ms': 'remote', 'fallback.enabled': 'remote', 'light.report_seconds': 'file' },
}

function bridge(states: Record<string, PiSettingsState | null>, answer: (id: string, change: PiSettingsChange) => PiSettingsOutcome) {
  const sent: [string, PiSettingsChange][] = []
  return {
    sent,
    bridge: {
      piSettings: (id: string): PiSettingsStatus => ({ connected: true, state: states[id] ?? null }),
      changePiSettings: vi.fn(async (id: string, change: PiSettingsChange) => {
        sent.push([id, change])
        return answer(id, change)
      }),
    },
  }
}

describe('the Pi agents\' settings in a backup', () => {
  it('takes only the settings changed from the app', () => {
    expect(piOverridesOf(STATE)).toEqual({ 'presence.hold_ms': 750, 'fallback.enabled': false })
  })

  it('exports each display whose agent has some, and none without a bridge', () => {
    const { bridge: fake } = bridge({ hallway: STATE, kitchen: { ...STATE, source: {} } }, () => ({ kind: 'offline' }))
    expect(piSettingsForBackup(fake, ['hallway', 'kitchen', 'study'])).toEqual({ hallway: { 'presence.hold_ms': 750, 'fallback.enabled': false } })
    expect(piSettingsForBackup(undefined, ['hallway'])).toEqual({})
  })

  it('sends them, resetting on replace what the backup doesn\'t have, and says how each went', async () => {
    const { bridge: fake, sent } = bridge({ hallway: STATE }, (id) => {
      if (id === 'hallway') return { kind: 'answer', result: { request_id: 'a', ok: true, revision: 5, applied: 'reloading', errors: [] } }
      if (id === 'kitchen') return { kind: 'answer', result: { request_id: 'b', ok: false, revision: 1, applied: null, errors: [{ path: 'presence.hold_ms', message: 'must be at most 10000' }] } }
      return { kind: 'timeout' }
    })

    const results = await sendPiSettings(fake, [
      { display_id: 'hallway', overrides: { 'presence.hold_ms': 500 } },
      { display_id: 'kitchen', overrides: { 'presence.hold_ms': 99_999 } },
      { display_id: 'study', overrides: { 'fallback.enabled': true } },
    ], 'replace')

    expect(sent[0]).toEqual(['hallway', { base_revision: null, changes: { 'presence.hold_ms': 500 }, reset: ['fallback.enabled'] }])
    expect(results).toEqual([
      { display_id: 'hallway', count: 1, outcome: 'sent', message: null },
      { display_id: 'kitchen', count: 1, outcome: 'refused', message: 'presence.hold_ms: must be at most 10000' },
      { display_id: 'study', count: 1, outcome: 'timeout', message: null },
    ])
  })

  it('leaves what the backup doesn\'t have on merge, and says offline without MQTT', async () => {
    const { bridge: fake, sent } = bridge({ hallway: STATE }, () => ({ kind: 'offline' }))
    await sendPiSettings(fake, [{ display_id: 'hallway', overrides: { 'presence.hold_ms': 500 } }], 'merge')
    expect(sent[0]![1].reset).toEqual([])
    expect(await sendPiSettings(undefined, [{ display_id: 'hallway', overrides: { 'presence.hold_ms': 500 } }], 'merge')).toEqual([{ display_id: 'hallway', count: 1, outcome: 'offline', message: null }])
  })
})
