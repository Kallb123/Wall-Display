import type { PhotoSourceSettings } from '../../../../shared/settings'
import { removePhotoSource } from '../../../settings/photos'

// Takes the unsplash source away. Refused while a feed, layout, schedule or pool
// still uses it.
export default defineEventHandler((): PhotoSourceSettings => {
  const uses = readPhotoUses()
  saveSettingsChange(raw => removePhotoSource(raw, 'unsplash', uses))
  return readPhotoSourceSettings()
})
