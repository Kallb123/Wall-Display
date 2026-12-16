import type { TilesResponse } from '../../../shared/tiles'

// Every tile, in order, for the settings page's Tiles tab, with the last
// reading of each entity they read (what the displays are sent: the state, the
// unit and the attributes a tile names), whether Home Assistant is set up to
// read them, and the displays a tile can show on.
// Reading is open, like the rest of the reads, and holds no secret: not the
// Home Assistant address or token.
export default defineEventHandler((): TilesResponse => {
  const { homeassistant, displays } = useConfig()
  return {
    tiles: useTileLibrary().get(),
    readings: useTiles()?.readings() ?? {},
    homeassistant: homeassistant !== undefined,
    displays: displays.map(display => ({ id: display.id, name: display.name })),
  }
})
