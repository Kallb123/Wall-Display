// What `GET /api/shared` answers (PR W.1): the photos shared to the wall from a phone, and
// the settings that decide how long they are kept, and the limits of one upload.
// Types and constants only, so the settings page, the remote's share sheet and the
// server use one shape and one set of numbers. Snake_case, as on the wire.
// Nothing here says who shared a photo: the server doesn't record that.

/** The most photos in one upload, a file's size and an upload's size, in bytes. The server enforces them while reading, and the share sheet checks them first so it can say so before anything is sent. */
export const SHARE_LIMITS = {
  files: 20,
  fileBytes: 25 * 1024 * 1024,
  totalBytes: 100 * 1024 * 1024,
} as const

/** One shared photo in the list, newest first. */
export interface SharedPhotoSummary {
  /** The lowercase hex SHA-256 of the stored WebP: what `show_shared` and `DELETE /api/shared/:id` take. */
  id: string
  /** Where the stored picture is served from: `/shared/<id>.webp`. */
  url: string
  /** Size of the stored picture in pixels. */
  width: number
  height: number
  /** The caption the sharer gave (up to 120 characters), or null. It is the photo's credit on the wall. */
  caption: string | null
  /** When the photo was taken, as an ISO 8601 instant, from its EXIF date before that was dropped. Null when it had none. */
  taken_at: string | null
  /** When it was last shared, as an ISO 8601 instant. Sharing the same photo again moves this on. */
  shared_at: string
  /** The display it was last shared to. */
  display_id: string
  /** Whether a display's share is holding it now, which is also why pruning never deletes it. */
  on_show: boolean
}

/** The answer of `GET /api/shared`. */
export interface SharedPhotosStatus {
  /** `share.enabled`. When false the list is empty and uploads are refused. */
  enabled: boolean
  /** `share.hold_minutes`: the hold when an upload doesn't say. */
  hold_minutes: number
  /** `share.keep_days`: 0 keeps them for ever. */
  keep_days: number
  /** `share.max_mb`. */
  max_mb: number
  /** What the stored shared photos take up, in bytes, and how many there are. */
  bytes: number
  count: number
  /** Every stored shared photo, newest shared first. */
  photos: SharedPhotoSummary[]
}
