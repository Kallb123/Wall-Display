import type { TileBody } from '../../shared/tiles'
import { unknownDisplay } from '../tiles/body'
import { TileError } from '../tiles/store'

/** Runs a tile write and answers a `TileError` it throws as the HTTP error it stands for. Anything else passes through. */
export function answeringTileErrors<T>(run: () => T): T {
  try {
    return run()
  } catch (error) {
    if (!(error instanceof TileError)) throw error
    throw createError({ statusCode: error.statusCode, statusMessage: error.statusCode === 409 ? 'Conflict' : 'Bad Request', message: error.message })
  }
}

/** Answers 400 for a tile that names a display the config does not have. */
export function checkTileDisplays(body: Pick<TileBody, 'displays'>): void {
  const unknown = unknownDisplay(body, useConfig().displays.map(display => display.id))
  if (unknown !== undefined) throw createError({ statusCode: 400, statusMessage: 'Bad Request', message: `displays: unknown display "${unknown}"` })
}
