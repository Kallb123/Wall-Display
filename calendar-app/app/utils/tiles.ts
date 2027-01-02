import type { Component } from 'vue'
import {
  Battery, Bell, Bike, Car, CloudRain, Coffee, DoorOpen, Droplets, Fan, Flame, Gauge, House, Leaf, Lightbulb, Lock, LockOpen,
  Mail, Moon, Music, Package, Plug, Power, Recycle, Shirt, ShoppingCart, Snowflake, Sun, Thermometer, Trash2, Tv, Umbrella,
  WashingMachine, Wifi, Wind, Zap,
} from 'lucide-vue-next'
import { TILE_TEXT_PARTS, isTileIcon, tileDetail, tileUnderline, tileValueAt, tileVisible } from '../../shared/tiles'
import type { Tile, TileDetail, TileIcon, TileTextPart, TileTextStyles, TileUnderline, TileValue, WallTiles } from '../../shared/tiles'
import type { CardStyle, ResolvedPaneOptions } from '../../shared/layouts'
import { OVERLAY_SIZE_SCALES } from './photoOverlay'

// What the `tiles` pane draws (issue 73): the tiles that show now, each with
// its icon, tint and value, and how its pane draws it (`tileLookOf`: the size
// and opacities its layout sets). Which show, and what each says, is
// shared/tiles.ts; this only turns that into what the view needs. Pure apart
// from the icon components.

/** The icon component for each name a tile can use. */
export const TILE_ICON_COMPONENTS: Record<TileIcon, Component> = {
  'battery': Battery,
  'bell': Bell,
  'bike': Bike,
  'car': Car,
  'cloud-rain': CloudRain,
  'coffee': Coffee,
  'door-open': DoorOpen,
  'droplets': Droplets,
  'fan': Fan,
  'flame': Flame,
  'gauge': Gauge,
  'home': House,
  'leaf': Leaf,
  'lightbulb': Lightbulb,
  'lock': Lock,
  'lock-open': LockOpen,
  'mail': Mail,
  'moon': Moon,
  'music': Music,
  'package': Package,
  'plug': Plug,
  'power': Power,
  'recycle': Recycle,
  'shirt': Shirt,
  'shopping-cart': ShoppingCart,
  'snowflake': Snowflake,
  'sun': Sun,
  'thermometer': Thermometer,
  'trash': Trash2,
  'tv': Tv,
  'umbrella': Umbrella,
  'washing-machine': WashingMachine,
  'wifi': Wifi,
  'wind': Wind,
  'zap': Zap,
}

/** One tile as the pane draws it. */
export interface ShownTile {
  id: string
  label: string
  /** The icon to draw: a component for a named icon, a string for an emoji, or null for none. */
  icon: Component | string | null
  /** The tint of the icon and the value, or null for the theme's text colour. */
  colour: string | null
  value: TileValue
  /** The smaller line under the value, or null for none. */
  detail: TileDetail | null
  /** The bar along its bottom, or null for none. */
  underline: TileUnderline | null
  /** How each part of its text is drawn, where that is not as designed. */
  textStyles: TileTextStyles
}

/** How a pane draws one of its tiles: the factor it is drawn at (1 for `m`), how opaque its card's background and its icon and text are, from 0 to 1, and what the card is (the theme's tile colour, or glass). */
export interface TileLook {
  scale: number
  background: number
  foreground: number
  card: CardStyle
}

/** A tile drawn as it always was: the middle size, opaque, on the theme's colour. What a full-screen view and the tile editor's preview draw. */
export const PLAIN_TILE_LOOK: TileLook = { scale: 1, background: 1, foreground: 1, card: 'theme' }

/** How the pane with `options` draws the tile `id`: what the layout sets for that tile, else what it sets for all of them. Every tile of a pane has the same card. */
export function tileLookOf(options: Pick<ResolvedPaneOptions, 'tile_size' | 'background_opacity' | 'foreground_opacity' | 'tile_styles' | 'card_style'>, id: string): TileLook {
  const own = options.tile_styles[id]
  return {
    scale: OVERLAY_SIZE_SCALES[own?.size ?? options.tile_size],
    background: (own?.background_opacity ?? 100) / 100,
    foreground: (own?.foreground_opacity ?? 100) / 100,
    card: options.card_style,
  }
}

/**
 * The tiles a pane draws: the ones it chose (`tile_ids`, a pane option), in
 * their own order, or, when it chose none (null), every one but those that the
 * layout's other Tiles panes chose (`elsewhere`). An id no tile has any more is
 * ignored.
 */
export function chosenTiles(tiles: WallTiles, tileIds: readonly string[] | null, elsewhere: readonly string[] = []): WallTiles {
  if (tileIds === null) {
    return elsewhere.length === 0 ? tiles : { tiles: tiles.tiles.filter(tile => !elsewhere.includes(tile.id)), readings: tiles.readings }
  }
  const chosen = new Set(tileIds)
  return { tiles: tiles.tiles.filter(tile => chosen.has(tile.id)), readings: tiles.readings }
}

/** The tiles a pane shows now, in order: the ones whose conditions all hold, with what each says. */
export function shownTiles(tiles: WallTiles, now: Date, timeZone: string): ShownTile[] {
  return tiles.tiles
    .filter(tile => tileVisible(tile, tiles.readings, now, timeZone))
    .map(tile => shownTile(tile, tiles.readings, now))
}

/** One tile as it is drawn at `now`, whether or not its conditions hold. */
export function shownTile(tile: Tile, readings: WallTiles['readings'], now: Date): ShownTile {
  return {
    id: tile.id,
    label: tile.label,
    icon: iconOf(tile),
    colour: tile.colour ?? null,
    value: tileValueAt(tile, readings, now),
    detail: tileDetail(tile, readings),
    underline: tileUnderline(tile, readings),
    textStyles: tile.text_styles ?? {},
  }
}

/** The classes of one part of a tile's text: its weight, when it has its own, and whether it is dimmed. */
export function tileTextClasses(styles: TileTextStyles, part: TileTextPart): string[] {
  const { weight, dimmed } = styles[part] ?? {}
  return [...(weight ? [weight] : []), ...(dimmed ? ['dimmed'] : [])]
}

/** The CSS variables that size the parts of a tile's text (`--label-scale` and so on), for the parts that are not their usual size. */
export function tileTextScales(styles: TileTextStyles): Record<string, number> {
  return Object.fromEntries(TILE_TEXT_PARTS.flatMap((part) => {
    const size = styles[part]?.size ?? 'm'
    return size === 'm' ? [] : [[`--${part}-scale`, OVERLAY_SIZE_SCALES[size]]]
  }))
}

function iconOf(tile: Pick<Tile, 'icon'>): Component | string | null {
  if (tile.icon === undefined) return null
  return isTileIcon(tile.icon) ? TILE_ICON_COMPONENTS[tile.icon] : tile.icon
}

/** The smallest a pane's tiles are shrunk to, to fit it: below this they would be too small to read, and the pane clips the rest. */
export const MIN_TILES_FIT = 0.25

/**
 * The largest factor, from `min` up to 1, at which `fits` says the tiles fit
 * their pane: 1 when they fit as they are, else a binary search in `steps`
 * halvings, so to within (1 − min) / 2^steps. `min` when even that does not
 * fit. `fits` is assumed to hold for every factor below one where it holds.
 */
export function largestFit(fits: (scale: number) => boolean, min = MIN_TILES_FIT, steps = 8): number {
  if (fits(1)) return 1
  let low = min
  let high = 1
  for (let step = 0; step < steps; step++) {
    const middle = (low + high) / 2
    if (fits(middle)) low = middle
    else high = middle
  }
  return low
}
