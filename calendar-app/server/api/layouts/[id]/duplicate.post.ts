import type { CustomLayout } from '../../../../shared/layouts'
import { duplicateLayout } from '../../../layouts/store'

// Copies a layout, the user's own or a pre-made one (`premade:month`), as
// "Copy of …" and answers 201 with the copy. 404 if there is no such layout.
export default defineEventHandler((event): CustomLayout => {
  // Decoded, because the colon in a pre-made layout's id arrives as %3A.
  const id = getRouterParam(event, 'id', { decode: true }) ?? ''
  const copy = duplicateLayout(useDb(), id, new Date())
  if (!copy) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown layout "${id}"` })
  useLayouts().changed()
  setResponseStatus(event, 201)
  return copy
})
