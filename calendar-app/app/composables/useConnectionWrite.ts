import type { ConnectionSettings } from '../../shared/settings'

/**
 * One connection's save on the System or Home Assistant tab (issue 207): `useSettingsWrite` for a
 * write that answers the connections as they are saved now. Each connection
 * has its own, so one's error doesn't sit under another.
 */
export function useConnectionWrite(pin: ReturnType<typeof usePinRequest>) {
  return useSettingsWrite<ConnectionSettings>(pin)
}
