import type { CustomLayout } from '../../shared/layouts'
import { choiceIdOf, layoutChoices } from '../../shared/premade-layouts'
import type { View } from '../../shared/display'

/**
 * The layouts to choose from or to name on a settings page: the pre-made ones
 * at once, and the user's own when the server has sent them. If it can't, the
 * pre-made ones still work and a layout of the user's reads as its id.
 */
export function useLayoutLibrary() {
  const layouts = ref<CustomLayout[]>([])
  const choices = computed(() => layoutChoices(layouts.value))

  onMounted(async () => {
    try {
      layouts.value = await $fetch<CustomLayout[]>('/api/layouts')
    } catch {
      // The page says itself when the server is out of reach.
    }
  })

  /** The name of what a state, a command or a step shows. */
  function nameOf(shown: { view: View, layout?: string | null }): string {
    const id = choiceIdOf(shown)
    return choices.value.find(choice => choice.id === id)?.name ?? id ?? 'None'
  }

  return { choices, nameOf }
}
