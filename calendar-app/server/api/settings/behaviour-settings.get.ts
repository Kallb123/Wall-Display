import type { BehaviourSettings } from '../../../shared/settings'

// The time zone, the events kept, the button and the brightness curve as they
// are saved, for the forms on the System, Calendars and Displays tabs.
export default defineEventHandler((): BehaviourSettings => readBehaviourSettings())
