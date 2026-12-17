import { resolve } from 'node:path'
import { resolveConfigPaths } from '../config/paths'
import { setConfigStore } from '../config/state'
import { startConfigStore } from '../config/store'

// Runs after the database opens (00.db) and before anything that needs config.
// The config is kept in the database (issue 207): on the first start
// config.yaml is copied in, and after that the database's config is used (see
// server/config/store.ts). Loading is synchronous so a bad config stops the
// server before it listens.
export default defineNitroPlugin(() => {
  // A hot reload runs this again in the same process, so drop the old store first.
  setConfigStore(undefined)

  const { configFile, secretsFile } = resolveConfigPaths({
    env: process.env,
    dev: import.meta.dev,
    devConfigFile: resolve(process.cwd(), 'config.dev.yaml'),
  })

  try {
    const store = startConfigStore({ db: useDb(), bus: useEventBus(), env: process.env, configFile, secretsFile })
    setConfigStore(store)
    const config = store.config()
    console.info(`[config] loaded from the database (copied from ${store.copy().sourceFile}): ${config.people.length} people, ${config.calendars.length} calendars, ${config.displays.length} displays`)
  } catch (error) {
    console.error(`[config] ${error instanceof Error ? error.message : String(error)}`)
    throw error
  }
})
