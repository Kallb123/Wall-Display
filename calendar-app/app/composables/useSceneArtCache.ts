import { specialDayArtUrl } from '../../shared/special-days'

/**
 * Asks for the art files of the scenes a schedule's steps show (schedules
 * P.10), once each, so the display's service worker keeps them in `wall-art`
 * and a scene step still has its pictures when the server is out of reach. The
 * page only fetches: the worker does the keeping (public/display-sw.js), and
 * nothing is decoded or held here, because the Pi has little memory. Without a
 * worker (dev, a browser without one) it is a few wasted requests. A file that
 * can't be fetched is tried again the next time the list changes.
 */
export function useSceneArtCache(names: MaybeRefOrGetter<readonly string[]>) {
  const asked = new Set<string>()

  watch(() => toValue(names).join('\n'), () => {
    for (const name of toValue(names)) {
      if (asked.has(name)) continue
      asked.add(name)
      fetch(specialDayArtUrl(name))
        .then(response => response.ok ? response.blob() : Promise.reject(new Error(String(response.status))))
        .catch(() => asked.delete(name))
    }
  }, { immediate: true })
}
