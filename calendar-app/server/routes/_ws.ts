import type { ServerMessage } from '../../shared/display'
import { NO_TILES } from '../../shared/tiles'
import { displaySettings, photoSourcesOf } from '../settings/displaySettings'
import { parseSocketQuery } from '../ws/query'
import { getSocketHub } from '../ws/hub'

// The WebSocket at `/_ws?display=<id>&role=display|remote&version=<x.y.z>`. A new connection
// gets the display's whole state, the weather, the special days, the next
// alarm (each null when there is none yet), the display's kitchen timers (an
// empty list when there is no `timers` block or nothing has been read yet), its
// tiles and their readings (none when Home Assistant is not set up), the
// custom layouts, the schedule library, the star chart and the display's settings, then
// every `state.updated`, `events.updated`, `weather.updated`,
// `special_days.updated`, `alarm.updated`, `timers.updated`, `tiles.updated`, `layouts.updated`, `schedules.updated`, `stars.updated` and `settings.updated` (the control,
// weather, special days, alarm and settings plugins connect the event bus to the hub,
// and the timers and tiles plugins send to the hub themselves).
// The display shows the state and the remote shows what the display is
// showing, so both only listen.
export default defineWebSocketHandler({
  // A bad query is refused here, before the connection is upgraded.
  upgrade(request) {
    const query = parseSocketQuery(request.url, displayId => useDisplayControl().hasDisplay(displayId))
    if (!query.ok) return new Response(query.message, { status: query.status })
  },

  open(peer) {
    const query = parseSocketQuery(peer.request.url, displayId => useDisplayControl().hasDisplay(displayId))
    if (!query.ok) {
      peer.close(1008, query.message)
      return
    }

    getSocketHub().add(peer, query)
    const message: ServerMessage = { type: 'state.updated', display_id: query.displayId, state: useDisplayControl().getState(query.displayId) }
    peer.send(JSON.stringify(message))
    const weather: ServerMessage = { type: 'weather.updated', weather: useWeather()?.get() ?? null }
    peer.send(JSON.stringify(weather))
    const specialDays: ServerMessage = { type: 'special_days.updated', special_days: useSpecialDays()?.get() ?? null }
    peer.send(JSON.stringify(specialDays))
    const alarm: ServerMessage = { type: 'alarm.updated', alarm: useAlarm()?.get() ?? null }
    peer.send(JSON.stringify(alarm))
    const timers: ServerMessage = { type: 'timers.updated', display_id: query.displayId, timers: useTimers()?.get(query.displayId) ?? [] }
    peer.send(JSON.stringify(timers))
    const tiles: ServerMessage = { type: 'tiles.updated', display_id: query.displayId, tiles: useTiles()?.get(query.displayId) ?? NO_TILES }
    peer.send(JSON.stringify(tiles))
    const layouts: ServerMessage = { type: 'layouts.updated', layouts: useLayouts().get() }
    peer.send(JSON.stringify(layouts))
    // The schedule library, so the wall can run its schedule while the server is out of reach (schedules P.6), with the dates its special-day overrides cover (P.9).
    const schedules: ServerMessage = { type: 'schedules.updated', schedules: useSchedules().get(), override_days: useLibraryOverrideDays(), scene_looks: useLibrarySceneLooks() }
    peer.send(JSON.stringify(schedules))
    const stars: ServerMessage = { type: 'stars.updated', stars: useStars().get() }
    peer.send(JSON.stringify(stars))
    const settings: ServerMessage = {
      type: 'settings.updated',
      display_id: query.displayId,
      settings: displaySettings(useSettings().config(), query.displayId, photoSourcesOf(usePhotos()?.configured() ?? [])),
    }
    peer.send(JSON.stringify(settings))
  },

  // Commands go through POST /api/displays/:id/commands, not the socket, so anything the client sends is ignored.
  message() {},

  close(peer) {
    getSocketHub().remove(peer)
  },

  error(peer) {
    getSocketHub().remove(peer)
  },
})
