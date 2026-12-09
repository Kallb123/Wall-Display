import type { Db } from '../db/client'
import { listShared } from './store'

// How long shared photos are kept and how much room they may take (the config's
// `share.keep_days` and `share.max_mb`). Works out which to delete; the caller
// deletes them through the same path as `DELETE /api/shared/:id`, so the walls
// and the feed follow.

export interface PruneOptions {
  db: Db
  /** Photos shared longer ago than this many days are due. 0 keeps them for ever. */
  keepDays: number
  /** The most the photos may take up, in bytes. The oldest are due first. */
  maxBytes: number
  /** Photos that are never due: on a display's share now, or just uploaded. */
  protect: ReadonlySet<string>
  now: Date
}

/** The ids of the photos to delete, oldest first: those past their keep time, then the oldest while the total is over the limit. A protected photo is never one of them. */
export function photosToPrune({ db, keepDays, maxBytes, protect, now }: PruneOptions): string[] {
  // Oldest first.
  const rows = listShared(db).reverse()
  const due: string[] = []
  const cutoff = keepDays > 0 ? now.getTime() - keepDays * 24 * 60 * 60 * 1000 : null
  let total = rows.reduce((sum, row) => sum + row.bytes, 0)
  const remaining = []
  for (const row of rows) {
    if (cutoff !== null && row.sharedAt.getTime() < cutoff && !protect.has(row.id)) {
      due.push(row.id)
      total -= row.bytes
    } else {
      remaining.push(row)
    }
  }
  for (const row of remaining) {
    if (total <= maxBytes) break
    if (protect.has(row.id)) continue
    due.push(row.id)
    total -= row.bytes
  }
  return due
}
