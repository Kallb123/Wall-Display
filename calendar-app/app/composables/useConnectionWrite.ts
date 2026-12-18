import type { ConnectionSettings } from '../../shared/settings'
import { connectionFailure } from '~/utils/connections'
import { SERVER_UNREACHABLE } from '~/utils/settings'

/**
 * One connection's save on the Setup tab (issue 207): runs a write through the
 * shared PIN request (so a missing PIN opens the page's dialog and the write is
 * tried again once one is accepted), and keeps what the form shows about it:
 * that it is saving, the outcome line, the problem with each field, and the
 * problems that belong to no field (such as Home Assistant still being read).
 * Each connection has its own, so one's error doesn't sit under another.
 */
export function useConnectionWrite(pin: ReturnType<typeof usePinRequest>) {
  const saving = ref(false)
  const outcome = ref<{ tone: 'note' | 'error', text: string } | null>(null)
  const fieldErrors = ref<Record<string, string>>({})
  const problems = ref<string[]>([])

  function clear() {
    outcome.value = null
    fieldErrors.value = {}
    problems.value = []
  }

  /** Runs `request`; on success `done` gets what the server answered (the connections as they are saved now; the Calendars editor uses it too, for its own answer). Answers whether it was saved. */
  async function run<T = ConnectionSettings>(
    request: (headers: Record<string, string>) => Promise<T>,
    done: (settings: T) => void,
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
      outcome.value = { tone: 'error', text: status === null ? SERVER_UNREACHABLE : status === 400 ? message ?? 'The server refused that' : 'The server couldn\'t save that' }
      return false
    } finally {
      saving.value = false
    }
  }

  return { saving, outcome, fieldErrors, problems, run, clear }
}
