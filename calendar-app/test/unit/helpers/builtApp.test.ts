import { createServer } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'
import { nextPort } from '../../helpers/builtApp'

afterEach(() => vi.restoreAllMocks())

it('passes over a port that is in use, and says so', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const first = nextPort()
  const holder = createServer()
  await new Promise<void>((resolve, reject) => holder.on('error', reject).listen(first + 1, '127.0.0.1', resolve))
  try {
    expect(nextPort()).toBe(first + 2)
    expect(warn).toHaveBeenCalledOnce()
    expect(warn.mock.calls[0]![0]).toContain(`port ${first + 1} is in use`)
  }
  finally {
    await new Promise(resolve => holder.close(resolve))
  }
})
