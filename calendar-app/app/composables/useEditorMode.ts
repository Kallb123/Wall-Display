import type { ConfigKind } from '../../shared/config-kinds'
import type { CodeFormat } from '~/utils/codeEditor'
import { browserStorage } from '~/utils/displayCache'

/** Whether the settings page's editors show their form or their code (issue 202). */
export type EditorMode = 'form' | 'code'

const STORAGE_KEY = 'wallcal.settings.editor'

interface Stored {
  mode: EditorMode
  format: CodeFormat
}

function readStored(): Stored {
  try {
    const raw = JSON.parse(browserStorage()?.getItem(STORAGE_KEY) ?? 'null') as Partial<Stored> | null
    return {
      mode: raw?.mode === 'code' ? 'code' : 'form',
      format: raw?.format === 'json' ? 'json' : 'yaml',
    }
  } catch {
    return { mode: 'form', format: 'yaml' }
  }
}

/**
 * Form or code, and YAML or JSON, for every editor on the settings page: one
 * choice, so an editor opened next opens the way the last was left, and kept
 * in the browser for the next visit. Switching is free at any moment: the form
 * and the code edit the same draft.
 */
export function useEditorMode(): { mode: Ref<EditorMode>, format: Ref<CodeFormat> } {
  const state = useState<Stored>('settings-editor-mode', readStored)
  const save = () => {
    try {
      browserStorage()?.setItem(STORAGE_KEY, JSON.stringify(state.value))
    } catch {
      // Not kept for next time; it still works now.
    }
  }
  return {
    mode: computed({ get: () => state.value.mode, set: (mode) => { state.value = { ...state.value, mode }; save() } }),
    format: computed({ get: () => state.value.format, set: (format) => { state.value = { ...state.value, format }; save() } }),
  }
}

const schemas = new Map<ConfigKind, Promise<unknown>>()

/** A kind's JSON Schema from `GET /api/schemas/<kind>`, asked for once a page; null when the server can't be reached. */
export function configJsonSchema(kind: ConfigKind): Promise<unknown> {
  let schema = schemas.get(kind)
  if (!schema) {
    schema = $fetch(`/api/schemas/${kind}`).catch(() => {
      schemas.delete(kind)
      return null
    })
    schemas.set(kind, schema)
  }
  return schema
}
