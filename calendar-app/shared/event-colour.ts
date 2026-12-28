// The colour of a whole event's background, as an event style or a calendar
// sets it: `#RRGGBB`, or `transparent` for no background at all. Shared by the
// config's schema, the settings page and the views.

/** No background: the event's text sits straight on what is behind it. */
export const TRANSPARENT = 'transparent'

export const EVENT_COLOUR_PATTERN = /^(#[0-9a-fA-F]{6}|transparent)$/
export const EVENT_COLOUR_MESSAGE = 'must be a colour like "#C67139" (quote it, as # starts a YAML comment) or transparent'
