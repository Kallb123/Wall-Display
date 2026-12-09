// The fallback for a share sent to the remote (PR W.2) when the remote's
// service worker is not running. The worker normally answers this POST itself,
// keeping the photos for the page (public/remote-sw.js); a phone whose worker
// is not installed yet, or was cleared, lands here instead. The photos are not
// read: there is nowhere to keep them, so the answer is a 303 to the remote
// with `share=unavailable`, which tells the user to open the remote once and
// share again. It sits outside /api, so the remote PIN does not guard it, and
// it reads and stores nothing.
export default defineEventHandler((event) => {
  const { id } = getQuery(event)
  const query = typeof id === 'string' && id ? `id=${encodeURIComponent(id)}&` : ''
  return sendRedirect(event, `/remote?${query}share=unavailable`, 303)
})
