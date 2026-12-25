// The styles model (PR 5.7a). Every view that draws the calendar comes in two
// styles, Soft (today's look, the default) and Classic (ruled rows, dots and
// flat bars). A display has a `style`, may give any view a style of its own
// (`styles`), and a pane of a custom layout may fix its own or follow the
// display. Pure, so the server, the display page and both editors share it.

export const STYLES = ['soft', 'classic'] as const
export type Style = (typeof STYLES)[number]

/** The views and layout components that have a style. `week_photo` draws its week in `styles.week`; `photo`, `night` and `custom` have none. */
export const STYLED_COMPONENTS = ['month', 'week', 'week_parts', 'agenda', 'days', 'today', 'stars'] as const
export type StyledComponent = (typeof STYLED_COMPONENTS)[number]

/** Whether a layout component (or view) has a style: the photo has none. */
export function isStyledComponent(component: string): component is StyledComponent {
  return (STYLED_COMPONENTS as readonly string[]).includes(component)
}

/** A style for every styled component: what a view is given. */
export type ViewStyles = Record<StyledComponent, Style>

/** The styles a display sets for single views, as written in config: a key that is left out follows the display's `style`. */
export type StyleOverrides = Partial<Record<StyledComponent, Style>>

/** What a pane of a custom layout can choose: its own style, or `display` to follow the wall. */
export const PANE_STYLES = ['display', ...STYLES] as const
export type PaneStyle = (typeof PANE_STYLES)[number]

/** Every view's style, from the display's `style` with its per-view choices on top. */
export function resolveStyles(style: Style, styles: StyleOverrides = {}): ViewStyles {
  const resolved = {} as ViewStyles
  for (const component of STYLED_COMPONENTS) resolved[component] = styles[component] ?? style
  return resolved
}

/** The style a pane draws in: `display` follows the wall's style for the pane's component. */
export function paneStyle(displayStyle: Style, pane: PaneStyle): Style {
  return pane === 'display' ? displayStyle : pane
}

/** All Soft, for settings cached before styles existed. */
export const ALL_SOFT: ViewStyles = Object.freeze(resolveStyles('soft'))

export const STYLE_LABELS: Record<Style, string> = { soft: 'Soft', classic: 'Classic' }

/** What the settings page and the layout editor call a pane's style choice. */
export const PANE_STYLE_LABELS: Record<PaneStyle, string> = { display: 'Display', soft: 'Soft', classic: 'Classic' }

/** What the Displays tab calls each styled component: the layout editor's names, but for the star chart's. */
export const STYLED_COMPONENT_LABELS: Record<StyledComponent, string> = {
  month: 'Month',
  week: 'Day columns',
  week_parts: 'Day parts rows',
  agenda: 'Agenda',
  days: 'Day tiles',
  today: 'Today',
  stars: 'Star chart',
}
