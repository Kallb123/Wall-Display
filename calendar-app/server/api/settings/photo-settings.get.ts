import type { PhotoSourceSettings } from '../../../shared/settings'

// The photo sources and sharing as saved (issue 207), for the Photos tab's
// editors. Reading is open. The Immich address and both keys are write-only:
// only the Immich host, and whether each key is set, are sent.
export default defineEventHandler((): PhotoSourceSettings => readPhotoSourceSettings())
