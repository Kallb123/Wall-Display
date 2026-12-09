import type { SharedPhotosStatus } from '../../../shared/sharing'
import { sharedPhotosStatus } from '../../sharing/status'

// The photos shared to the wall from a phone, newest first, and the settings that decide
// how long they are kept (PR W.1): what the settings page's Shared list shows. Open, like
// every GET: there is no secret in it, and nothing says who shared a photo. With sharing
// turned off it answers `enabled: false` and an empty list.
export default defineEventHandler((): SharedPhotosStatus => {
  const sharing = useSharing()
  if (sharing) return sharing.status()
  const { share } = useSettings().config()
  return sharedPhotosStatus({ db: useDb(), config: share, onShow: new Set() })
})
