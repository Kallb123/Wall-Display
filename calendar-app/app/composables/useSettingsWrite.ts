import { connectionFailure } from '~/utils/connections'
import { SERVER_UNREACHABLE } from '~/utils/settings'

/**
 * One form's save on the settings pages (issue 207), whatever the write
 * answers: runs a write through the shared PIN request (a missing PIN
 * opens the page's dialog and the write is tried again once one is accepted),
 * and keeps what the form shows about it: that it is saving, the outcome line,
 * the problem with each field (keyed by body path, `aliases[1]`) and the
 * problems that belong to no field (what still uses a person being removed).
 */
export function useSettingsWrite<T>(pin: ReturnType<typeof usePinRequest>) {
  const saving = ref(false)
  const outcome = ref<{ tone: 'note' | 'error', text: string } | null>(null)
  const fieldErrors = ref<Record<string, string>>({})
  const problems = ref<string[]>([])

  function clear() {
    outcome.value = null
    fieldErrors.value = {}
    problems.value = []
  }

  /** Runs `request`; on success `done` gets the answer. Answers whether it went through. */
  async function run(
    request: (headers: Record<string, string>) => Promise<T>,
    done: (answer: T) => void,
    success: string,
  ): Promise<boolean> {
    if (saving.value) return false
    saving.value = true
    clear()
    try {
      const answered = await pin.guard(request, () => run(request, done, success))
      if (!answered) return false
      done(answered.value)
      outcome.value = { tone: 'note', text: success }
      return true
    } catch (caught) {
      const { status, message, fields, problems: rest } = connectionFailure(caught)
      fieldErrors.value = fields
      problems.value = rest
      outcome.value = { tone: 'error', text: status === null ? SERVER_UNREACHABLE : status === 400 ? message ?? 'The server refused that' : status === 404 ? message ?? 'That is no longer there' : (status === 409 || status === 504) && message ? message : 'The server couldn\'t save that' }
      return false
    } finally {
      saving.value = false
    }
  }

  return { saving, outcome, fieldErrors, problems, run, clear }
}
