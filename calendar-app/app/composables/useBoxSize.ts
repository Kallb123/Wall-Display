/**
 * An element's width and height in px, before any transform (so stage px on the
 * wall), kept up to date as it changes. Both are 0 until it is mounted, and where
 * there is no layout engine (the component tests).
 */
export function useBoxSize(element: Ref<HTMLElement | null>) {
  const size = reactive({ width: 0, height: 0 })
  let observer: ResizeObserver | null = null

  function measure() {
    size.width = element.value?.clientWidth ?? 0
    size.height = element.value?.clientHeight ?? 0
  }

  onMounted(() => {
    measure()
    if (typeof ResizeObserver === 'undefined' || !element.value) return
    observer = new ResizeObserver(measure)
    observer.observe(element.value)
  })
  onBeforeUnmount(() => observer?.disconnect())

  return size
}
