import type { BinSettings } from '../../../shared/settings'
import { binSettings } from '../../settings/bins'

// The kinds of bin and when the wall reminds of them.
export default defineEventHandler((): BinSettings => binSettings(useConfig()))
