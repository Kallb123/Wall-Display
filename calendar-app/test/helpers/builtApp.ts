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
// are below the range that Linux hands out ports from by default (32768 up).
// Where that range is wider, an outgoing connection can be given one of them
// and the server can't listen on it, so CI reserves them (ci.yml).
const FIRST_PORT = 20_000
const PORTS_PER_WORKER = 100
let servers = 0

/** The port of this test file's next server. */
export function nextPort(): number {
  return FIRST_PORT + Number(process.env.VITEST_POOL_ID ?? 0) * PORTS_PER_WORKER + servers++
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
