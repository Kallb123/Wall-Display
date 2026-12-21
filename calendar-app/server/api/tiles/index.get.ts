import type { TilesResponse } from '../../../shared/tiles'
import { layoutsByTile } from '../../tiles/layouts'

// Every tile, in order, for the settings page's Layouts tab, with the last
// reading of each entity they read (what the displays are sent: the state, the
// unit and the attributes a tile names), whether Home Assistant is set up to
// read them, the displays a tile can show on, and the layouts whose Tiles
// pane chose each tile.
// Reading is open, like the rest of the reads, and holds no secret: not the
// Home Assistant address or token.
export default defineEventHandler((): TilesResponse => {
  const { homeassistant, displays } = useConfig()
  return {
    tiles: useTileLibrary().get(),
    readings: useTiles()?.readings() ?? {},
    chosen_by: layoutsByTile(useLayouts().get()),
    homeassistant: homeassistant !== undefined,
    displays: displays.map(display => ({ id: display.id, name: display.name })),
  }
})
