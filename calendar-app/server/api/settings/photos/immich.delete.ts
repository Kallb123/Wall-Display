import type { PhotoSourceSettings } from '../../../../shared/settings'
import { removePhotoSource } from '../../../settings/photos'

// Takes the immich source away. Refused while a feed, layout, schedule or pool
// still uses it.
export default defineEventHandler((): PhotoSourceSettings => {
  const uses = readPhotoUses()
  saveSettingsChange(raw => removePhotoSource(raw, 'immich', uses))
  return readPhotoSourceSettings()
})
