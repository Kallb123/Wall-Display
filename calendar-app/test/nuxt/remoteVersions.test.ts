import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { DisplayVersions } from '../../shared/version'
import RemoteVersions from '../../app/components/remote/RemoteVersions.vue'

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }))
mockNuxtImport('$fetch', () => fetchMock)

afterEach(() => {
  fetchMock.mockReset()
})

async function open(versions: DisplayVersions) {
  fetchMock.mockResolvedValue(versions)
  const wrapper = await mountSuspended(RemoteVersions, { props: { displayId: 'hallway' } })
  await flushPromises()
  return (id: string) => wrapper.get(`[data-testid="version-${id}"]`).text()
}

describe('the remote\'s versions', () => {
  it('shows what each part is running, with nothing to say when they match', async () => {
    const row = await open({ server: '0.3.0', wall: ['0.3.0'], agent: '0.3.0' })

    expect(fetchMock).toHaveBeenCalledWith('/api/displays/hallway/versions')
    for (const id of ['server', 'wall', 'agent']) {
      expect(row(id)).toContain('0.3.0')
      expect(row(id)).not.toContain('Older')
    }
  })

  it('says which part is behind the server, and how to update it', async () => {
    const row = await open({ server: '0.10.0', wall: ['0.9.0', '0.10.0'], agent: '0.9.0' })

    expect(row('wall')).toContain('0.9.0, 0.10.0')
    expect(row('wall')).toContain('Hard reload')
    expect(row('agent')).toContain('Pull the new image')
  })

  it('counts a wall page that does not say its version as behind', async () => {
    const row = await open({ server: '0.3.0', wall: [null], agent: null })

    expect(row('wall')).toContain('Unknown')
    expect(row('wall')).toContain('Hard reload')
  })

  it('says when no wall is connected and the Pi has not reported', async () => {
    const row = await open({ server: '0.3.0', wall: [], agent: null })

    expect(row('wall')).toContain('Not connected')
    expect(row('agent')).toContain('Not reported')
    expect(row('agent')).not.toContain('Older')
  })
})
