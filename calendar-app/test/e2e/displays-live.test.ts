import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, setup, url } from '@nuxt/test-utils/e2e'
import type { DisplayState, ServerMessage } from '../../shared/display'
import { builtApp } from '../helpers/builtApp'

// Issue 207: displays are added, renamed and removed while the app runs. A new
// display has state and takes a socket at once, a rename reaches its walls as
// `settings.updated`, and a removal tells them (`display.removed`), closes
// them, and the display is unknown from then on.
const appDir = fileURLToPath(new URL('../..', import.meta.url))

describe('displays follow a save', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wallcal-e2e-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const configFile = join(dir, 'config.yaml')
  writeFileSync(configFile, readFileSync(join(appDir, 'config.dev.yaml'), 'utf8').replaceAll('file:./', `file:${appDir}/`))

  await setup({ ...builtApp, env: { WALLCAL_CONFIG_FILE: configFile, WALLCAL_DATA_DIR: join(dir, 'data') } })

  /** A socket that collects what the server sends, and notes when it is closed. */
  function connect(query: string) {
    const socket = new WebSocket(url(`/_ws?${query}`).replace(/^http/, 'ws'))
    const messages: ServerMessage[] = []
    const waiting: (() => void)[] = []
    let closed = false
    const wake = () => {
      for (const resolve of waiting.splice(0)) resolve()
    }
    socket.addEventListener('message', (event) => {
      messages.push(JSON.parse(String(event.data)) as ServerMessage)
      wake()
    })
    socket.addEventListener('close', () => {
      closed = true
      wake()
    })
    const opened = new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve())
      socket.addEventListener('error', () => reject(new Error('the socket did not open')))
    })
    /** Resolves with the first message from index `from` on that passes `match`. */
    async function next(match: (message: ServerMessage) => boolean, from = 0): Promise<ServerMessage> {
      const deadline = Date.now() + 10_000
      for (;;) {
        const found = messages.slice(from).find(match)
        if (found) return found
        if (Date.now() > deadline) throw new Error(`no matching message, got ${JSON.stringify(messages)}`)
        await new Promise<void>((resolve) => {
          waiting.push(resolve)
          setTimeout(resolve, 200)
        })
      }
    }
    async function untilClosed(): Promise<void> {
      const deadline = Date.now() + 10_000
      while (!closed) {
        if (Date.now() > deadline) throw new Error('the socket was not closed')
        await new Promise<void>((resolve) => {
          waiting.push(resolve)
          setTimeout(resolve, 200)
        })
      }
    }
    return { socket, messages, opened, next, untilClosed }
  }

  it('POST /api/settings/displays adds a display that has state at once, and takes a socket', async () => {
    await expect($fetch('/api/displays/den/state')).rejects.toMatchObject({ statusCode: 404 })

    await $fetch('/api/settings/displays', { method: 'POST', body: { id: 'den', name: 'Den', initial_state: { view: 'week' } } })

    const state = await $fetch<DisplayState>('/api/displays/den/state')
    expect(state.view).toBe('week')
    const wall = connect('display=den&role=display')
    await wall.opened
    const first = await wall.next(message => message.type === 'state.updated')
    expect(first).toMatchObject({ display_id: 'den', state: { view: 'week' } })
    wall.socket.close()
  })

  it('a rename reaches the wall as settings.updated, and a removal tells the wall and the remote, closes them and makes the display unknown', async () => {
    const wall = connect('display=den&role=display')
    const remote = connect('display=den&role=remote')
    await Promise.all([wall.opened, remote.opened])
    await wall.next(message => message.type === 'settings.updated')
    const before = wall.messages.length

    await $fetch('/api/settings/displays/den', { method: 'PUT', body: { name: 'Back room', initial_state: { view: 'week' } } })

    const renamed = await wall.next(message => message.type === 'settings.updated' && message.settings.name === 'Back room', before)
    expect(renamed).toMatchObject({ display_id: 'den' })

    await $fetch('/api/settings/displays/den', { method: 'DELETE' })

    expect(await wall.next(message => message.type === 'display.removed')).toEqual({ type: 'display.removed', display_id: 'den' })
    expect(await remote.next(message => message.type === 'display.removed')).toEqual({ type: 'display.removed', display_id: 'den' })
    await Promise.all([wall.untilClosed(), remote.untilClosed()])
    await expect($fetch('/api/displays/den/state')).rejects.toMatchObject({ statusCode: 404 })
    const left = await $fetch<{ id: string }[]>('/api/displays')
    expect(left.map(display => display.id)).toEqual(['hallway'])
  })
})
