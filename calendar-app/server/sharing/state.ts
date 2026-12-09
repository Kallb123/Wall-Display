import type { SharingService } from './service'

// Holds the running sharing service between the photos plugin and useSharing(). Not auto-imported.
let current: SharingService | undefined

export function setSharing(service: SharingService | undefined): void {
  current = service
}

export function getSharing(): SharingService | undefined {
  return current
}
