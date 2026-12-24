import type { DisplaySettings, DisplayState, View } from './display'
import { transposeArrangement } from './layouts'
import type { CustomLayout, CustomLayoutInput, LayoutArrangement, LayoutComponent, LayoutOptions } from './layouts'

// The pre-made layouts (issue 249): what the app has on the wall without anyone
// building anything. Each is an ordinary layout of the same view components a
// user's own layouts are made of, drawn by the same code, so the wall only ever
// shows a layout. They are part of the app and not rows in the database: they
// are always there, can't be edited or deleted, and "Make a copy" turns one into
// a layout of the user's own.
//
// On the wire a pre-made layout keeps the name it has always had, the `view`
// (`{ view: 'month' }` in the state, a schedule's step, a trigger or Home
// Assistant's View select), and a user's own layout is the view `custom` with
// its id. So nothing that was saved before has to change. `LayoutChoice` puts
// the two in one list for the interfaces, which never speak of views.
// Pure: no I/O, no Vue.

/** A view that names a pre-made layout: every one but `custom`, which stands for a layout of the user's own. */
export type PremadeView = Exclude<View, 'custom'>

/** What the wall needs of a layout to draw it, pre-made or the user's own. */
export type WallLayout = CustomLayoutInput & { id: string }

export interface PremadeLayout extends WallLayout {
  view: PremadeView
  /** One line on what it shows. */
  description: string
}

/** A pre-made layout's id. The colon keeps it apart from every id a user's layout can have (`LAYOUT_ID_PATTERN`). */
export const PREMADE_ID_PREFIX = 'premade:'
export const premadeId = (view: PremadeView): string => `${PREMADE_ID_PREFIX}${view}`

const only = (component: LayoutComponent): LayoutArrangement => ({ rows: [{ size: 1, panes: [{ component, size: 1 }] }] })

function premade(view: PremadeView, name: string, description: string, landscape: LayoutArrangement, options: LayoutOptions = {}): PremadeLayout {
  return { id: premadeId(view), view, name, description, landscape, portrait: transposeArrangement(landscape), options, photo_feed: null }
}

/** Every pre-made layout, in the order the lists show them. */
export const PREMADE_LAYOUTS: readonly PremadeLayout[] = [
  premade('month', 'Month', 'The whole month, with today and the next few days beside it.', only('month')),
  premade('agenda', 'Agenda', 'Today and tomorrow in full.', only('agenda')),
  premade('week', 'Week', 'Seven days, hour by hour.', only('week')),
  premade('week_parts', 'Day parts', 'The week, with each day split into morning, afternoon and evening.', only('week_parts')),
  premade('week_photo', 'Week and photo', 'A photo beside the week, or above it on a portrait wall.', { rows: [{ size: 1, panes: [{ component: 'photo', size: 3 }, { component: 'week', size: 4 }] }] }),
  premade('photo', 'Photo frame', 'Photos on the whole screen, with the time, the weather and the next event.', only('photo'), { photo: { show_next_event: true } }),
  premade('night', 'Night', 'A very dim clock on black, for a dark room.', only('night')),
].map(layout => layout.view === 'week_photo'
  // The photo is wider than it is tall above the week, so it takes a smaller share there.
  ? { ...layout, portrait: { rows: [{ size: 2, panes: [{ component: 'photo', size: 1 }] }, { size: 3, panes: [{ component: 'week', size: 1 }] }] } }
  : layout)

const byView = new Map(PREMADE_LAYOUTS.map(layout => [layout.view, layout]))

/** The pre-made layout a view names. */
export const premadeLayout = (view: PremadeView): PremadeLayout => byView.get(view)!

/** The pre-made layout with this id (`premade:month`), or undefined. */
export const premadeById = (id: string): PremadeLayout | undefined => PREMADE_LAYOUTS.find(layout => layout.id === id)

/** The layout a display shows: the pre-made one its view names, or the user's own that its `layout` does. Null for one that has been deleted, or not been heard of yet. */
export function shownLayout<T extends { id: string }>(state: Pick<DisplayState, 'view' | 'layout'>, layouts: readonly T[]): T | PremadeLayout | null {
  if (state.view !== 'custom') return premadeLayout(state.view)
  return layouts.find(layout => layout.id === state.layout) ?? null
}

/**
 * A pre-made layout as one display draws it. A user's layout says for each pane
 * whether it has the weather next to its dates and the events' locations; a
 * pre-made one can't be edited, so there the display's own settings decide.
 */
export function premadeLayoutFor(view: PremadeView, settings: Partial<Pick<DisplaySettings, 'weather_on_dates' | 'show_locations'>>): PremadeLayout {
  const layout = premadeLayout(view)
  const options: LayoutOptions = { ...layout.options }
  for (const component of ['month', 'week', 'week_parts', 'agenda'] as const) {
    if (!layout.landscape.rows.some(row => row.panes.some(pane => pane.component === component))) continue
    options[component] = {
      ...options[component],
      weather_on_dates: settings.weather_on_dates?.[component] ?? true,
      show_locations: settings.show_locations ?? true,
    }
  }
  return { ...layout, options }
}

/** One layout in a list to choose from: what to show for it, and how the state and the commands name it. */
export interface LayoutChoice {
  /** Unique in the list, for a key or a select's value: `premade:month`, or a user's layout's id. */
  id: string
  name: string
  view: View
  /** The user's layout, or null for a pre-made one. */
  layout: string | null
}

/**
 * Every layout to choose from: the pre-made ones, then the user's. A user's
 * layout from before the pre-made ones may already be called "Month"; it keeps
 * its name, and the pre-made one is told apart, so no two choices read the same.
 */
export function layoutChoices(layouts: readonly Pick<CustomLayout, 'id' | 'name'>[]): LayoutChoice[] {
  const taken = new Set(layouts.map(layout => layout.name.toLowerCase()))
  return [
    ...PREMADE_LAYOUTS.map(({ id, name, view }) => ({ id, view, layout: null, name: taken.has(name.toLowerCase()) ? `${name} (pre-made)` : name })),
    ...layouts.map(({ id, name }) => ({ id, name, view: 'custom' as const, layout: id })),
  ]
}

/** The command that puts the layout with this id, from a list of choices, on the wall. */
export function showLayoutCommand(id: string): { type: 'set_layout', layout: string } | { type: 'set_view', view: PremadeView } {
  const premade = premadeById(id)
  return premade ? { type: 'set_view', view: premade.view } : { type: 'set_layout', layout: id }
}

/** What the layout with this id, from a list of choices, is on the wall: the state's `view` and, for a layout of the user's, its `layout`. */
export function shownByChoice(id: string): { view: View, layout: string | null } {
  const premade = premadeById(id)
  return premade ? { view: premade.view, layout: null } : { view: 'custom', layout: id }
}

/** The id, in a list of choices, of what a state or a schedule's step shows. Null when it names no layout. */
export function choiceIdOf(shown: { view: View, layout?: string | null }): string | null {
  return shown.view === 'custom' ? shown.layout ?? null : premadeId(shown.view)
}

/** Whether a name is a pre-made layout's, ignoring case, so a user's layout can't be saved under it. */
export const isPremadeName = (name: string): boolean => PREMADE_LAYOUTS.some(layout => layout.name.toLowerCase() === name.trim().toLowerCase())
