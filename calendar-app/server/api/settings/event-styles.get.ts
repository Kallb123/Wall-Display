import type { EventStyleSettings } from '../../../shared/settings'
import { eventStyleSettings } from '../../settings/eventStyles'

// The styles for events of every calendar, in the order they are tried.
export default defineEventHandler((): EventStyleSettings => eventStyleSettings(useConfig()))
