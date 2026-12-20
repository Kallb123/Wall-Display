import type { PhotoSourceSettings } from '../../../../../shared/settings'
import { applyPhotoFeedRemove } from '../../../../settings/photos'

// Removes a feed of `photos.feeds`, unless a layout, schedule, pool or a
// display's initial state still shows it.
export default defineEventHandler((event): PhotoSourceSettings => {
  const id = getRouterParam(event, 'id') ?? ''
  const uses = readPhotoUses()
  saveSettingsChange(raw => applyPhotoFeedRemove(raw, id, uses))
  return readPhotoSourceSettings()
})
