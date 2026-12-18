import type { DisplaySetupStatus } from '../../../../shared/settings'
import { deleteDisplayState } from '../../../control/store'
import { applyDisplayRemove } from '../../../settings/displays'

// Removes a display, unless it is the last or a timer, trigger or tile still
// names it. Its stored state goes with it, so a display added again with the
// same id starts afresh from its initial_state.
export default defineEventHandler((event): DisplaySetupStatus => {
  const id = getRouterParam(event, 'id') ?? ''
  // A tile with `displays: null` is for every display, so only a list that names this one counts.
  const tileLabels = useTileLibrary().get().filter(tile => tile.displays?.includes(id)).map(tile => tile.label)
  saveSettingsChange(raw => applyDisplayRemove(raw, id, tileLabels))
  deleteDisplayState(useDb(), id)
  return readDisplaySetupStatus()
})
