/**
 * Settings a tab edits: read once when the page opens, not polled, so a form
 * being filled in is never pulled from under the person. Each save answers
 * with the settings as they are now, which the page puts in `data`.
 */
export function useSettingsRead<T>(url: string) {
  const data = ref<T | null>(null) as Ref<T | null>
  const failed = ref(false)

  async function load() {
    try {
      data.value = await $fetch<T>(url)
      failed.value = false
    } catch {
      failed.value = true
    }
  }

  onMounted(load)

  return { data, failed, load }
}
