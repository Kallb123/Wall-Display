import { getTiles } from '../tiles/state'
import type { TilesService } from '../tiles/service'

/**
 * The Home Assistant tiles service, or undefined when the config has no `tiles`
 * block. Started at boot by `server/plugins/12.tiles.ts`. Server code only.
 * Call it inside a handler, not at import time.
 */
export function useTiles(): TilesService | undefined {
  return getTiles()
}
