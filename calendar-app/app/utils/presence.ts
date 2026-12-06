import type { PresenceDetailStatus, PresenceInputStatus, PresenceMode, PresenceStatus } from '../../shared/presence'
import { STALE_DETAIL_SECONDS } from '../../shared/presence'
import type { ChipStatus } from './settings'

// The words the Displays tab's presence panel and the remote's Presence section
// use for what the Pi agent says (presence-sensing-plan §6). Pure, so the
// wording is tested without a page: no Nuxt imports.

/** The fused answer in words. `present` is what `pi/presence` said, and is used until the detail has arrived. */
export function presenceStateLabel(state: boolean | null): string {
  if (state === null) return 'No reading yet'
  return state ? 'Someone there' : 'Nobody'
}

/** The fused answer as a status chip: someone there is lit, nobody is plain, and no reading is a ring. */
export function presenceChip(state: boolean | null): ChipStatus {
  return { label: presenceStateLabel(state), tone: state === null ? 'off' : 'ok', detail: null }
}

/** The fused answer from the detail's `ON` or `OFF`, as the boolean the helpers above take. */
export function presenceFromDetail(state: 'ON' | 'OFF' | null): boolean | null {
  return state === null ? null : state === 'ON'
}

const MODE_LABELS: Record<PresenceMode, string> = {
  any: 'Any sensor',
  confirm: 'Confirmed',
  score: 'Score',
}

export function presenceModeLabel(mode: PresenceMode): string {
  return MODE_LABELS[mode]
}

/** One input's own answer. `null` is not "nobody": it has no reading, has failed or is blind. */
export function presenceInputState(present: boolean | null): string {
  if (present === null) return 'Don\'t know'
  return present ? 'Someone' : 'Nobody'
}

/** How an input is doing, worst first: a failed input is not also "switched off". */
export function presenceInputHealth(input: Pick<PresenceInputStatus, 'healthy' | 'blind' | 'off'>): string {
  if (!input.healthy) return 'Failed'
  if (input.off) return 'Switched off'
  if (input.blind) return 'Can\'t see'
  return 'Working'
}

/** The camera switch: what `pi/camera/state` says. */
export function presenceCameraLabel(camera: 'on' | 'off'): string {
  return camera === 'on' ? 'On' : 'Off'
}

/**
 * The short extras an input has, in a fixed order, as strings to list: only the
 * ones its kind has (a key that is missing is not shown, one that is `null` is
 * "no reading"), and the unconfirmed count only when there is one.
 */
export function presenceInputExtras(input: PresenceInputStatus): string[] {
  const extras: string[] = []
  if (input.distance_m !== undefined) {
    extras.push(input.distance_m === null ? 'Nobody in range' : `${input.distance_m.toFixed(2)} m`)
  }
  if (input.people !== undefined) {
    extras.push(input.people === null ? 'No count' : `${input.people} ${input.people === 1 ? 'person' : 'people'}`)
  }
  if (input.motion !== undefined) {
    extras.push(input.motion === null ? 'No motion reading' : `Motion ${Number((input.motion * 100).toFixed(1))} %`)
  }
  if (input.ghosts > 0) extras.push(`${input.ghosts} unconfirmed`)
  return extras
}

/** The agent has gone quiet: its detail is older than it ever should be. */
export function presenceStale(detail: Pick<PresenceDetailStatus, 'age_seconds'>): boolean {
  return detail.age_seconds >= STALE_DETAIL_SECONDS
}

/** How long ago the detail arrived: "Updated just now", "Updated 40 s ago", or, once stale, "No update for 3 minutes". */
export function presenceAgeLabel(detail: Pick<PresenceDetailStatus, 'age_seconds'>): string {
  if (presenceStale(detail)) {
    const minutes = Math.floor(detail.age_seconds / 60)
    return `No update for ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
  }
  return detail.age_seconds < 5 ? 'Updated just now' : `Updated ${detail.age_seconds} s ago`
}

/** What the page shows as the fused answer: the detail's, else `pi/presence`'s. */
export function presenceNow(status: PresenceStatus): boolean | null {
  return status.detail ? presenceFromDetail(status.detail.state) ?? status.present : status.present
}
