import { describe, expect, it } from 'vitest'
import { displayFields } from '../../../server/config/schema'
import { STYLED_COMPONENTS } from '../../../shared/styles'
import { load, loadError, minimalConfig } from './helpers'

// A display's style (PR 5.7a): `style`, a style for single views in `styles`,
// and `month_style`, which is the older name for `styles.month`.

const withDisplay = (display: Record<string, unknown>) => {
  const raw = minimalConfig()
  raw.displays = [{ id: 'hallway', name: 'Hallway', ...display }]
  return raw
}

describe('a display\'s style', () => {
  it('is Soft with no per-view styles when the config says nothing', async () => {
    const { config } = await load({ config: minimalConfig() })

    expect(config.displays[0]).toMatchObject({ style: 'soft', styles: {} })
    expect(config.displays[0]).not.toHaveProperty('month_style')
  })

  it('takes style: classic, and a per-view style over it', async () => {
    const { config } = await load({ config: withDisplay({ style: 'classic', styles: { week: 'soft', stars: 'classic' } }) })

    expect(config.displays[0]).toMatchObject({ style: 'classic', styles: { week: 'soft', stars: 'classic' } })
  })

  it('reads month_style as the older name for styles.month, and drops it', async () => {
    const { config } = await load({ config: withDisplay({ month_style: 'classic' }) })

    expect(config.displays[0]).toMatchObject({ style: 'soft', styles: { month: 'classic' } })
    expect(config.displays[0]).not.toHaveProperty('month_style')
  })

  it('keeps the other per-view styles beside the month_style alias', async () => {
    const { config } = await load({ config: withDisplay({ month_style: 'classic', styles: { agenda: 'classic' } }) })

    expect(config.displays[0]!.styles).toEqual({ agenda: 'classic', month: 'classic' })
  })

  it('refuses month_style and styles.month together, naming both', async () => {
    const error = await loadError({ config: withDisplay({ month_style: 'classic', styles: { month: 'soft' } }) })

    expect(error.message).toContain('displays[0].month_style: set styles.month or month_style, not both: month_style is the older name for styles.month')
  })

  it('refuses a view that has no style, and a style that does not exist', async () => {
    expect((await loadError({ config: withDisplay({ styles: { photo: 'classic' } }) })).message).toContain('displays[0].styles.photo: unknown setting')
    expect((await loadError({ config: withDisplay({ styles: { week: 'chunky' } }) })).message).toContain('displays[0].styles.week: ')
    expect((await loadError({ config: withDisplay({ style: 'chunky' }) })).message).toContain('displays[0].style: ')
  })

  it('has a per-view key for every styled component', () => {
    expect(Object.keys(displayFields.styles.shape)).toEqual([...STYLED_COMPONENTS])
  })
})
