import { defineConfig } from '@playwright/test'

// The visual tests for /display (test/visual). They run against the built
// server, so run `pnpm build` first. The Playwright version is pinned in
// package.json so the Chromium here, and in CI, renders the same pixels as the
// one the baselines in test/visual/*-snapshots were made with.
// VISUAL_PORT lets several checkouts run their visual tests at once: each gets its own port and its own data directory.
const PORT = Number(process.env.VISUAL_PORT ?? 3999)
const DATA_DIR = PORT === 3999 ? '.data/visual' : `.data/visual-${PORT}`

export default defineConfig({
  testDir: 'test/visual',
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  expect: {
    toHaveScreenshot: { maxDiffPixelRatio: 0.002, animations: 'disabled' },
  },
  use: {
    baseURL: `http://localhost:${PORT}`,
    // The stage is 2560×1440, so that is the window it is judged in.
    viewport: { width: 2560, height: 1440 },
    // Headless Chromium takes its font hinting from the machine's fontconfig
    // unless told, so the same page drew narrower glyphs on CI than locally and
    // cut titles at a different letter. Fixed here, every machine draws text alike.
    launchOptions: { args: ['--font-render-hinting=none'] },
    deviceScaleFactor: 1,
    // The display registers a service worker (PR 5.8). Blocked here so `page.route` stays in charge of every request; install.spec.ts allows it for its own tests.
    serviceWorkers: 'block',
    timezoneId: 'Europe/London',
    locale: 'en-GB',
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: {
    // A fresh database each run, so nothing carries over between runs.
    command: `rm -rf ${DATA_DIR} && node .output/server/index.mjs`,
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      PORT: String(PORT),
      WALLCAL_CONFIG_FILE: 'test/visual/config.visual.yaml',
      WALLCAL_DATA_DIR: DATA_DIR,
    },
  },
})
