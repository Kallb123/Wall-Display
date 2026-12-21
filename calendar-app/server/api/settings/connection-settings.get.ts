import type { ConnectionSettings } from '../../../shared/settings'

// Home Assistant, MQTT and the PIN as they are saved, for the System and Home Assistant tabs'
// forms. Each secret is only `not_set`, `saved` or `environment`, and the
// addresses carry no credentials: nothing here can be used to sign in.
export default defineEventHandler((): ConnectionSettings => readConnectionSettings())
