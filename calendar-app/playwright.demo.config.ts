import { defineConfig } from '@playwright/test'
import base from './playwright.config'

// Takes the README's pictures (test/demo) and writes them to docs/images. Not a
// test, and not run in CI: run `pnpm build` and then `pnpm demo:images` when the
// wall looks different enough for the pictures to be out of date.
const PORT = 3997
const DATA_DIR = '.data/demo'

export default defineConfig({
  ...base,
  testDir: 'test/demo',
  workers: 2,
  use: { ...base.use, baseURL: `http://localhost:${PORT}` },
  webServer: {
    command: `rm -rf ${DATA_DIR} && node .output/server/index.mjs`,
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      PORT: String(PORT),
      WALLCAL_CONFIG_FILE: 'test/demo/config.demo.yaml',
      WALLCAL_DATA_DIR: DATA_DIR,
    },
  },
})
