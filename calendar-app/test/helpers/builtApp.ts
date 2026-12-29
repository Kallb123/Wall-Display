import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// The e2e tests (test/e2e) all run against one production build, `.output`,
// which test/e2e/globalSetup.ts makes once before any of them starts. Left to
// itself `setup()` from @nuxt/test-utils builds the app again for every
// `describe` that calls it, some twenty times over, and with several of those
// builds running side by side a slow machine took minutes and now and then ran
// past the setup's time limit.

/** The app's folder, calendar-app. */
export const APP_ROOT = fileURLToPath(new URL('../..', import.meta.url))

/** Where `nuxt build` puts the server the tests start. */
export const BUILT_OUTPUT = fileURLToPath(new URL('../../.output', import.meta.url))

// Ports. Left to itself, `setup()` asks for a free port, lets it go and starts
// the server on it. Another test file can be given the same one in between, and
// the server that comes second logs EADDRINUSE but stays up, so its tests talk
// to the other file's server. So each of vitest's workers that run at the same
// time has a hundred ports of its own, and each server the next of them. They
// are below the range that systems hand out free ports from.
const FIRST_PORT = 20_000
const PORTS_PER_WORKER = 100
let servers = 0

/**
 * Whether a server can listen on the port now. Asked in a process of its own,
 * as `builtApp.port` is a getter and can't wait for an answer.
 */
function canListen(port: number): boolean {
  const script = `require('node:net').createServer().on('error', () => process.exit(1)).listen(${port}, '127.0.0.1', () => process.exit(0))`
  return spawnSync(process.execPath, ['-e', script], { stdio: 'ignore' }).status === 0
}

/** The sockets on the port and the processes they belong to, where `ss` can say. */
function socketsOn(port: number): string {
  try {
    return execFileSync('ss', ['-Htanp', `sport = :${port}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || 'ss shows no socket on it'
  }
  catch {
    return 'ss could not say what has it'
  }
}

/**
 * The port of this test file's next server. CI has once found one in use
 * (`EADDRINUSE` on 20100, in config-store.test.ts) with nothing answering on
 * it, and the log didn't say what had it. So a port that can't be listened on
 * is passed over, and what has it goes in the log.
 */
export function nextPort(): number {
  const first = FIRST_PORT + Number(process.env.VITEST_POOL_ID ?? 0) * PORTS_PER_WORKER
  while (servers < PORTS_PER_WORKER) {
    const port = first + servers++
    if (canListen(port)) return port
    console.warn(`[e2e] port ${port} is in use, trying the next: ${socketsOn(port)}`)
  }
  throw new Error(`No free port from ${first} to ${first + PORTS_PER_WORKER - 1}`)
}

/**
 * What every e2e `setup()` starts with: no browser, the server from the build
 * that is already there and not a build of its own, and a port no other test
 * has. Spread it first and add the test's `env`; each spread is another port.
 */
export const builtApp = {
  browser: false,
  build: false,
  nuxtConfig: { nitro: { output: { dir: BUILT_OUTPUT } } },
  get port() {
    return nextPort()
  },
} as const
