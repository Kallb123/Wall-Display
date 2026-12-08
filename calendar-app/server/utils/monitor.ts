import { getMonitor } from '../monitor/state'
import type { MonitorService } from '../monitor/service'

/**
 * The service that drives the displays' monitors through Home Assistant, or
 * undefined when no display has a `monitor` block. Started at boot by
 * `server/plugins/11.monitor.ts`. Server code only. Call it inside a handler,
 * not at import time.
 */
export function useMonitor(): MonitorService | undefined {
  return getMonitor()
}
