import type { HaTriggerSocket } from '../triggers/socket'
import type { MonitorService } from './service'

// Holds the running monitor service, and the WebSocket that feeds it, between
// the monitor plugin and useMonitor(). Not auto-imported.
let current: MonitorService | undefined
let currentSocket: HaTriggerSocket | undefined

export function setMonitor(service: MonitorService | undefined): void {
  current = service
}

export function getMonitor(): MonitorService | undefined {
  return current
}

export function setMonitorSocket(socket: HaTriggerSocket | undefined): void {
  currentSocket = socket
}

export function getMonitorSocket(): HaTriggerSocket | undefined {
  return currentSocket
}
