import type { SharedPhotosStatus } from '../../shared/sharing'
import type { ShareConfig } from '../config/schema'
import type { Db } from '../db/client'
import { listShared, sharedTotals } from './store'

// What `GET /api/shared` answers. Fields are copied by name; there is nothing secret
// in the table, and nothing about who shared a photo is kept.

export interface SharedStatusArgs {
  db: Db
  config: Pick<ShareConfig, 'enabled' | 'hold_minutes' | 'keep_days' | 'max_mb' | 'max_video_seconds'>
  /** The ids on a display's share now. */
  onShow: ReadonlySet<string>
}

export function sharedPhotosStatus({ db, config, onShow }: SharedStatusArgs): SharedPhotosStatus {
  const totals = sharedTotals(db)
  return {
    enabled: config.enabled,
    hold_minutes: config.hold_minutes,
    keep_days: config.keep_days,
    max_mb: config.max_mb,
    max_video_seconds: config.max_video_seconds,
    bytes: totals.bytes,
    count: totals.count,
    photos: config.enabled
      ? listShared(db).map(row => ({
          id: row.id,
          url: `/shared/${row.id}.webp`,
          width: row.width,
          height: row.height,
          caption: row.caption,
          taken_at: row.takenAt?.toISOString() ?? null,
          shared_at: row.sharedAt.toISOString(),
          display_id: row.displayId,
          on_show: onShow.has(row.id),
          kind: row.kind,
          duration_ms: row.durationMs,
        }))
      : [],
  }
}
