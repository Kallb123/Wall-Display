import type { SpecialDaySceneInput } from './special-days'

// The starter scenes (architecture §6.6): ready-made looks with their art, so a
// takeover looks good before anyone has drawn anything. Adding one copies it
// into the scene library (`POST /api/special-day-scenes/starters/:id`), and
// from then on it is an ordinary scene. The art is in
// server/assets/starter-scenes/<id>/, as `tile.svg`, `full.svg` and
// `full-portrait.svg`, and `backdrop.svg` and `backdrop-portrait.svg` for one
// with a backdrop. Pure, so the settings page can list them.

export interface StarterScene {
  /** Names the starter and its art folder. Not the id the copy gets: that is a slug of the name, as for any scene. */
  id: string
  /** One line for the picker. */
  description: string
  /** What the copy is created with. */
  scene: SpecialDaySceneInput
  /** Whether it has a backdrop (`backdrop.svg` and `backdrop-portrait.svg`), a sky that stays behind the view while the rest of its art may go over it. */
  backdrop?: boolean
}

export const STARTER_SCENES: readonly StarterScene[] = [
  {
    id: 'birthday',
    description: 'Bunting, balloons and a cake with candles. Keeps the display\'s own theme, light or dark.',
    scene: { name: 'Birthday', lead: 'week', lead_days: null, takeover: true, takeover_lead: 'day', takeover_lead_days: null, greeting: 'Happy birthday, {who}!', palette: 'warm', animation: 'none' },
  },
  {
    id: 'christmas',
    description: 'Fairy lights, falling snow and a tree under a winter moon, on the frost palette.',
    scene: { name: 'Christmas', lead: 'month', lead_days: null, takeover: true, takeover_lead: 'day', takeover_lead_days: null, greeting: 'Merry Christmas!', palette: 'frost', animation: 'none' },
    backdrop: true,
  },
  {
    id: 'easter',
    description: 'A bunny, painted eggs and spring flowers, on the sage palette.',
    scene: { name: 'Easter', lead: 'week', lead_days: null, takeover: true, takeover_lead: 'day', takeover_lead_days: null, greeting: 'Happy Easter!', palette: 'sage', animation: 'none' },
    backdrop: true,
  },
  {
    id: 'fireworks',
    description: 'Bursts of colour over the rooftops on a plum night sky, for Bonfire Night or any night worth celebrating.',
    scene: { name: 'Fireworks', lead: 'week', lead_days: null, takeover: true, takeover_lead: 'day', takeover_lead_days: null, greeting: 'Time to celebrate!', palette: 'night', animation: 'none' },
    backdrop: true,
  },
  {
    id: 'new-year',
    description: 'Gold and silver fireworks, a clock at midnight and two glasses clinking, on the frost palette.',
    scene: { name: 'New Year', lead: 'week', lead_days: null, takeover: true, takeover_lead: 'day', takeover_lead_days: null, greeting: 'Happy New Year!', palette: 'frost', animation: 'none' },
    backdrop: true,
  },
]

/** The starter with this id, or undefined. */
export function findStarterScene(id: string): StarterScene | undefined {
  return STARTER_SCENES.find(starter => starter.id === id)
}

/** Where the settings page loads a starter's tile art from, to show it in the picker. */
export function starterTileUrl(id: string): string {
  return `/special-days/starters/${encodeURIComponent(id)}.svg`
}
