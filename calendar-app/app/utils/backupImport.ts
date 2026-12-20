import type { ImportKind, ImportPreview } from '../../shared/backup'
import { IMPORT_KINDS } from '../../shared/backup'

// What the import's preview says, for the Setup tab's Backup card (issue 207).
// Pure.

const KIND_LABELS: Record<ImportKind, string> = {
  config: 'Config sections',
  layouts: 'Layouts',
  schedules: 'Schedules',
  tiles: 'Tiles',
  photo_pools: 'Photo pools',
  special_day_scenes: 'Special day scenes',
  special_days: 'Special days',
  star_settings: 'Star charts',
  star_counts: 'Star counts',
  art: 'Special day pictures',
}

export interface ImportChangeLine {
  kind: ImportKind
  label: string
  added: string
  changed: string
  removed: string
}

/** Names as a short list: the first few, then how many more. */
function shortList(names: readonly string[], most = 6): string {
  if (names.length <= most) return names.join(', ')
  return `${names.slice(0, most).join(', ')} and ${names.length - most} more`
}

/** A line for each kind the import would change. Pictures are counted, not named: their names are hashes. */
export function importChangeLines(preview: ImportPreview): ImportChangeLine[] {
  return IMPORT_KINDS.flatMap((kind) => {
    const { added, changed, removed } = preview.changes[kind]
    if (added.length + changed.length + removed.length === 0) return []
    const say = (names: string[]) => kind === 'art' ? (names.length > 0 ? String(names.length) : '') : shortList(names)
    return [{ kind, label: KIND_LABELS[kind], added: say(added), changed: say(changed), removed: say(removed) }]
  })
}

/** Whether applying the preview would save nothing. */
export function importChangesNothing(preview: ImportPreview): boolean {
  return importChangeLines(preview).length === 0
}

/** The preview a refused apply sent back, if that is what `data` is. */
export function refusedImportPreview(data: unknown): ImportPreview | null {
  const inner = typeof data === 'object' && data !== null ? (data as { data?: unknown }).data : undefined
  if (typeof inner !== 'object' || inner === null) return null
  const preview = inner as Partial<ImportPreview>
  return Array.isArray(preview.problems) && Array.isArray(preview.missing_secrets) && typeof preview.changes === 'object' ? preview as ImportPreview : null
}
