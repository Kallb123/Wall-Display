import type { PhotoSourceSettings } from '../../../shared/settings'
import { applyShare } from '../../settings/photos'

// Sets sharing to the wall: on or off, how long a share holds the wall, how
// long and how much is kept, and the longest video. Turning it off is refused
// while a layout, schedule or pool shows the Shared feed.
export default defineEventHandler(async (event): Promise<PhotoSourceSettings> => {
  const body: unknown = await readBody(event)
  const uses = readPhotoUses()
  saveSettingsChange(raw => applyShare(raw, body, uses))
  return readPhotoSourceSettings()
})
