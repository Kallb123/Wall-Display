<script setup lang="ts">
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, BringToFront, ChevronDown, Copy, Minus, Monitor, Play, Plus, RotateCcw, SendToBack, Trash2 } from 'lucide-vue-next'
import { isStyledComponent, PANE_STYLE_LABELS, PANE_STYLES } from '../../../shared/styles'
import type { PaneStyle } from '../../../shared/styles'
import { CARD_STYLES, customLayoutInputSchema, DAY_GRID_STARTS, LAYER_COLUMNS, LAYER_ROWS, MAX_LAYOUT_LAYERS, MAX_DAY_GRID_COLUMNS, MAX_DAY_GRID_ROWS, MAX_STAR_GRID_COLUMNS, MAX_STAR_GRID_ROWS, MAX_PANEL_DAYS, MAX_WEEK_DAYS, MIN_DAY_GRID_COLUMNS, MIN_DAY_GRID_ROWS, MIN_STAR_GRID_COLUMNS, MIN_STAR_GRID_ROWS, MIN_PANEL_DAYS, MIN_WEEK_DAYS, OVERLAY_CORNERS, OVERLAY_SIZES, PANE_CORNERS, PANE_OPTIONS, PANE_SIZES, TIME_ANIMATIONS, isTilesComponent, layoutDayGrids, paneOptions, tilesChosenElsewhere } from '../../../shared/layouts'
import type { PhotoFeedChoice } from '../../../shared/settings'
import type { CardStyle, CustomLayout, CustomLayoutInput, DayGridStart, LayoutComponent, OverlayCorner, OverlaySize, PaneCardStyleKey, PaneCornerKey, PaneOptionKey, PaneSizeKey, PaneTileStyle, ResolvedPaneOptions, TilesComponent, TimeAnimation } from '../../../shared/layouts'
import LayoutFontPicker from './LayoutFontPicker.vue'
import LayoutPreview from './LayoutPreview.vue'
import { CARD_STYLE_LABELS, COMPONENT_LABELS, OVERLAY_CORNER_LABELS, OVERLAY_SIZE_LABELS, PANE_CORNER_LABELS, PANE_SIZE_LABELS, TIME_ANIMATION_LABELS, componentsOf, editorErrors, findPane, findTile, inputOf, layerOf, movePane, moveRow, moveTile, moveToLayer, newLayoutInput, offeredComponents, paneCornerDisabled, paneGrid, paneOptionDisabled, paneOptionLabel, paneSizeDisabled, paneStarGrid, photoFeedOptions, resetPortrait, resizeGridColumns, resizeGridRows, resizePane, resizeRow, resizeStarGridColumns, resizeTile, resizeStarGridRows, resizePanelDays, resizeWeekDays, sameInput, setGridStart, setPaneCardStyle, setPaneCorner, setPaneOption, setPaneSize, setPaneStyle, setPaneTiles, setPaneTileStyle, setPaneTilesLook, setPaneTimeAnimation, setPhotoFeed, tileSizeNote, toggleComponent, togglePaneTile } from '~/utils/layoutEditor'
import { fontKeysFor, layoutFontStyle, setLayoutFont } from '~/utils/layoutFonts'
import type { MoveDirection, Orientation, PaneAt, PaneTilesLookKey, Place, TileAt } from '~/utils/layoutEditor'
import '~/assets/special-days-form.css'

// The editor for one layout (PR 5.17): its name, the components it shows, and
// the arrangement of each orientation as a picture whose panes are tapped to
// select them and moved or resized with buttons (no dragging, so it works with
// a finger, a keyboard and a screen reader alike). The form is the draft; the
// manager above owns what happens to it (saving, deleting, asking the wall),
// and says what the server answered through `busy` and `serverError`. Make a
// new editor (a new `key`) for each layout shown.
//
// A pane can be lifted off the rows onto a layer (issue 184), where it floats
// over them as a tile on a grid of cells: it is then moved a cell at a time and
// sized in cells, and raised or lowered between the layers. Lowering it off the
// first layer puts it back in the rows.

const props = withDefaults(defineProps<{
  /** The layout being edited, or null for a new one. */
  saved: CustomLayout | null
  /** A photo source is set up, so the photo pane is on offer. */
  photosConfigured: boolean
  /** The action in progress (`save`, `delete`, …), so the buttons rest. */
  busy?: string | null
  /** What the server said was wrong with the last save. */
  serverError?: string | null
  /** The displays the layout can be put on. */
  displays?: readonly { id: string, name: string }[]
  /** The photo feeds that are set up, for the photo pane's "Photos from". Null while they are not known (or where the page cannot ask), which leaves the choice out. */
  photoFeeds?: readonly PhotoFeedChoice[] | null
  /** The Home Assistant tiles, in order, for the Tiles pane's choice. Null while they are not known (or where the page cannot ask), which leaves the choice out. */
  tiles?: readonly { id: string, label: string }[] | null
}>(), { busy: null, serverError: null, displays: () => [], photoFeeds: null, tiles: null })

const emit = defineEmits<{
  dirty: [dirty: boolean]
  save: [body: CustomLayoutInput]
  delete: []
  duplicate: []
  show: [displayId: string]
}>()

const id = useId()
const draft = ref<CustomLayoutInput>(props.saved ? inputOf(props.saved) : newLayoutInput())
const which = ref<Orientation>('landscape')
const picked = ref<LayoutComponent | null>(null)
const confirmingDelete = ref(false)

const isDirty = computed(() => props.saved === null || !sameInput(draft.value, inputOf(props.saved)))
watch(isDirty, dirty => emit('dirty', dirty), { immediate: true })

const arrangement = computed(() => draft.value[which.value])
const components = computed(() => componentsOf(draft.value))
/** The pane the controls act on: the one picked, or the first if it has gone. */
const selected = computed<LayoutComponent>(() => picked.value && layerOf(arrangement.value, picked.value) !== null ? picked.value : arrangement.value.rows[0]!.panes[0]!.component)
/** Where the selected pane is in the rows, or null when it is a tile on a layer. */
const paneAt = computed<PaneAt | null>(() => findPane(arrangement.value, selected.value))
/** Where the selected tile is on the layers, or null when it is a pane of the rows. */
const tileAt = computed<TileAt | null>(() => paneAt.value ? null : findTile(arrangement.value, selected.value))
const at = computed<Place>(() => paneAt.value ?? tileAt.value!)
/** The selected tile itself, for its cells. */
const tile = computed(() => tileAt.value ? arrangement.value.layers![tileAt.value.layer]!.tiles[tileAt.value.tile]! : null)
const rowCount = computed(() => arrangement.value.rows.length)
const layerCount = computed(() => arrangement.value.layers?.length ?? 0)
/** The layer the selected pane is on: 0 for the rows. */
const layer = computed(() => layerOf(arrangement.value, selected.value) ?? 0)
const paneSize = computed(() => paneAt.value ? arrangement.value.rows[paneAt.value.row]!.panes[paneAt.value.pane]!.size : 0)
const rowSize = computed(() => paneAt.value ? arrangement.value.rows[paneAt.value.row]!.size : 0)

/** The selected pane's day grid in this arrangement, or null when it is not the days pane. */
const dayGrid = computed(() => paneGrid(draft.value, which.value, at.value))
/** Whether that grid is a full month, which decides its own rows and columns. */
const fullMonth = computed(() => dayGrid.value?.start === 'month')
/** The selected pane's star chart grid in this arrangement, or null when it is not the stars pane. */
const starGrid = computed(() => paneStarGrid(draft.value, which.value, at.value))
/** Whichever grid the selected pane has (the day grid's tiles or the star chart's cards), with the words and limits that go with it. Null for any other pane. */
const gridShape = computed(() => {
  if (dayGrid.value) return { name: 'Day tiles', noun: 'day tiles', ...dayGrid.value, minRows: MIN_DAY_GRID_ROWS, maxRows: MAX_DAY_GRID_ROWS, minColumns: MIN_DAY_GRID_COLUMNS, maxColumns: MAX_DAY_GRID_COLUMNS }
  if (starGrid.value) return { name: 'Star chart', noun: 'star chart', ...starGrid.value, minRows: MIN_STAR_GRID_ROWS, maxRows: MAX_STAR_GRID_ROWS, minColumns: MIN_STAR_GRID_COLUMNS, maxColumns: MAX_STAR_GRID_COLUMNS }
  return null
})
const START_LABELS: Record<DayGridStart, string> = { today: 'Today', week: 'Start of week', month: 'Full month' }

/** The options the selected pane has, with what they are set to. Shared by both arrangements. */
const optionKeys = computed(() => PANE_OPTIONS[selected.value])
const optionValues = computed(() => paneOptions(draft.value, selected.value))
const toggleOption = (key: PaneOptionKey) => {
  draft.value = setPaneOption(draft.value, selected.value, key, !optionValues.value[key])
}
/** Whether the selected pane has a style to choose (the photo has none). */
const styled = computed(() => isStyledComponent(selected.value))
const pickStyle = (value: PaneStyle) => {
  draft.value = setPaneStyle(draft.value, selected.value, value)
}
/** What the photo frame's overlay pills or the Tiles pane's cards are drawn on: the theme's tile colour, or glass. */
const pickCardStyle = (key: PaneCardStyleKey, value: CardStyle) => {
  draft.value = setPaneCardStyle(draft.value, key, value, tilesPane.value)
}
/** How many days the selected pane shows, in both arrangements: the week's columns, or the Today panel's list. Null for any other pane. */
const dayCount = computed(() => {
  if (selected.value === 'week') return { days: optionValues.value.day_count, min: MIN_WEEK_DAYS, max: MAX_WEEK_DAYS, resize: resizeWeekDays }
  if (selected.value === 'today') return { days: optionValues.value.panel_days, min: MIN_PANEL_DAYS, max: MAX_PANEL_DAYS, resize: resizePanelDays }
  return null
})
const changeDays = (delta: 1 | -1) => {
  if (dayCount.value) draft.value = dayCount.value.resize(draft.value, delta)
}
/** The selected pane's corner choices: where the photo frame's overlays sit. */
const cornerKeys = computed(() => PANE_CORNERS[selected.value])
const pickCorner = (key: PaneCornerKey, value: string) => {
  draft.value = setPaneCorner(draft.value, selected.value, key, value as OverlayCorner)
}
/** The selected pane's size choices: how big each of the photo frame's overlays is. */
const sizeKeys = computed(() => PANE_SIZES[selected.value])
const pickSize = (key: PaneSizeKey, value: string) => {
  draft.value = setPaneSize(draft.value, selected.value, key, value as OverlaySize)
}

// How the photo frame's time changes, with a sample beside the choice that moves on a minute when a style is picked or Play is pressed, so it can be seen without waiting for the wall.
const sampleMinute = ref(41)
const sampleTime = computed(() => `09:${String(sampleMinute.value).padStart(2, '0')}`)
const playSample = () => {
  sampleMinute.value = (sampleMinute.value + 1) % 60
}
const pickTimeAnimation = (value: string) => {
  draft.value = setPaneTimeAnimation(draft.value, value as TimeAnimation)
  // Once the sample is drawn in the new style, so that is the one it moves in.
  void nextTick(playSample)
}

/** Where the photo pane gets its photos: the feeds on offer, and which is chosen. A feed is picked by its place in the list, because null (the display's choice) is not a value an option can hold. */
const feedOptions = computed(() => photoFeedOptions(props.photoFeeds ?? [], draft.value.photo_feed))
const feedIndex = computed(() => Math.max(0, feedOptions.value.findIndex(option => option.value === (draft.value.photo_feed ?? null))))
const pickFeed = (index: string) => {
  draft.value = setPhotoFeed(draft.value, feedOptions.value[Number(index)]?.value ?? null)
}

/** The Tiles pane the tile controls act on: the selected one (they show for no other pane). */
const tilesPane = computed<TilesComponent>(() => isTilesComponent(selected.value) ? selected.value : 'tiles')
/** Whether the layout has more than one Tiles pane, when "every tile" is every one the others did not pick. */
const severalTilesPanes = computed(() => components.value.filter(isTilesComponent).length > 1)
/** Which tiles that pane draws: null for every tile, else the ids ticked. */
const chosenTiles = computed(() => draft.value.options[tilesPane.value]?.tile_ids ?? null)
const tileOrder = computed(() => (props.tiles ?? []).map(tile => tile.id))
function toggleEveryTile() {
  // Switching "Every tile" off starts from nothing ticked, so the choice is made rather than assumed.
  draft.value = setPaneTiles(draft.value, chosenTiles.value === null ? [] : null, tilesPane.value)
}
const toggleTile = (tileId: string) => {
  draft.value = togglePaneTile(draft.value, tileId, tileOrder.value, tilesPane.value)
}
/** Chosen tiles that are no longer in the tile list (deleted since), so they can be taken out. */
const missingTiles = computed(() => (chosenTiles.value ?? []).filter(id => !tileOrder.value.includes(id)))
// How the Tiles pane draws its tiles: one size for all, how opaque its own ground (only seen when it floats on a layer) and everything on it are, and each tile's own size and opacities.
const tilesLook = computed(() => paneOptions(draft.value, tilesPane.value))
const tilesFloat = computed(() => (layerOf(draft.value.landscape, tilesPane.value) ?? 0) > 0 || (layerOf(draft.value.portrait, tilesPane.value) ?? 0) > 0)
const pickTilesLook = <K extends PaneTilesLookKey>(key: K, value: ResolvedPaneOptions[K]) => {
  draft.value = setPaneTilesLook(draft.value, key, value, tilesPane.value)
}
/** The tiles the pane draws, to style one by one: the chosen ones, or every one. */
const styledTiles = computed(() => (props.tiles ?? []).filter(choice => chosenTiles.value === null ? !tilesChosenElsewhere(draft.value, tilesPane.value).includes(choice.id) : chosenTiles.value.includes(choice.id)))
const pickTileStyle = <K extends keyof PaneTileStyle>(tileId: string, key: K, value: PaneTileStyle[K] | null) => {
  draft.value = setPaneTileStyle(draft.value, tileId, key, value, tilesPane.value)
}
const percent = (event: Event): number => Number((event.target as HTMLInputElement).value)
const tilesError = computed(() => errors.value.find(error => error.path === `options.${tilesPane.value}.tile_ids`)?.message ?? null)

const errors = computed(() => editorErrors(draft.value))
const nameError = computed(() => draft.value.name !== '' ? errors.value.find(error => error.path === 'name')?.message ?? null : null)
const canSave = computed(() => errors.value.length === 0 && isDirty.value && props.busy === null)

/** Whether the component can be switched on or off: the last one can't go, and the photo pane needs a photo source (unless it is already there). */
function toggleDisabled(component: LayoutComponent): boolean {
  const on = components.value.includes(component)
  // The last component can't go, nor the last pane of the rows under the layers.
  if (on) return toggleComponent(draft.value, component, false) === draft.value
  return component === 'photo' && !props.photosConfigured
}

function toggle(component: LayoutComponent) {
  const on = !components.value.includes(component)
  draft.value = toggleComponent(draft.value, component, on)
  if (!on || !isTilesComponent(component) || component === 'tiles' || !components.value.includes(component)) return
  // Another Tiles pane is for tiles of its own, so it is selected with nothing ticked yet, for them to be picked.
  picked.value = component
  if (props.tiles) draft.value = setPaneTiles(draft.value, [], component)
}

/** The draft with the selected pane or tile moved one step, or the same draft when it cannot go that way. */
const moved = (direction: MoveDirection) => paneAt.value
  ? movePane(draft.value, which.value, paneAt.value, direction)
  : moveTile(draft.value, which.value, tileAt.value!, direction)
function move(direction: MoveDirection) {
  draft.value = moved(direction)
}
const cannotMove = (direction: MoveDirection): boolean => moved(direction) === draft.value

const resizeWidth = (delta: 1 | -1) => {
  if (paneAt.value) draft.value = resizePane(draft.value, which.value, paneAt.value, delta)
}
const resizeHeight = (delta: 1 | -1) => {
  if (paneAt.value) draft.value = resizeRow(draft.value, which.value, paneAt.value.row, delta)
}
const shiftRow = (direction: 'up' | 'down') => {
  if (paneAt.value) draft.value = moveRow(draft.value, which.value, paneAt.value.row, direction)
}

/** The draft with the selected tile one cell bigger or smaller, or the same draft when it cannot be. */
const resizedTile = (side: 'width' | 'height', delta: 1 | -1) => tileAt.value ? resizeTile(draft.value, which.value, tileAt.value, side, delta) : draft.value
const sizeTile = (side: 'width' | 'height', delta: 1 | -1) => {
  draft.value = resizedTile(side, delta)
}

/** The draft with the selected pane one layer up (`1`) or down (`-1`), or the same draft when it cannot go. Raising off the top layer starts a new one. */
const layered = (delta: 1 | -1) => moveToLayer(draft.value, which.value, selected.value, layer.value + delta)
const shiftLayer = (delta: 1 | -1) => {
  // Kept selected, since the first pane of the rows (what is selected when nothing is picked) may be the one that leaves them.
  picked.value = selected.value
  draft.value = layered(delta)
}
/** Where the selected pane is, in words: its row, or its layer. */
const placeLabel = computed(() => layer.value === 0 ? `row ${(paneAt.value?.row ?? 0) + 1} of ${rowCount.value}` : `layer ${layer.value} of ${layerCount.value}`)

const gridRows = (delta: 1 | -1) => {
  draft.value = starGrid.value
    ? resizeStarGridRows(draft.value, which.value, at.value, delta)
    : resizeGridRows(draft.value, which.value, at.value, delta)
}
const gridColumns = (delta: 1 | -1) => {
  draft.value = starGrid.value
    ? resizeStarGridColumns(draft.value, which.value, at.value, delta)
    : resizeGridColumns(draft.value, which.value, at.value, delta)
}
const gridStart = (start: DayGridStart) => {
  draft.value = setGridStart(draft.value, which.value, at.value, start)
}

const MOVES: { direction: MoveDirection, icon: typeof ArrowUp, word: string }[] = [
  { direction: 'left', icon: ArrowLeft, word: 'left' },
  { direction: 'right', icon: ArrowRight, word: 'right' },
  { direction: 'up', icon: ArrowUp, word: 'up' },
  { direction: 'down', icon: ArrowDown, word: 'down' },
]

const pickedDisplay = ref('')
const target = computed(() => props.displays.find(display => display.id === pickedDisplay.value) ?? props.displays[0] ?? null)

// The code (issue 202): the layout as YAML or JSON. Once what is typed passes, it is the draft, and the picture below follows it.
const { mode } = useEditorMode()
const codeInvalid = ref(false)
/** The editor's own checks, beyond the schema's, for the code to show. */
const codeProblems = computed(() => errors.value.map(error => error.path ? `${error.path}: ${error.message}` : error.message))

function save() {
  if (canSave.value && !(mode.value === 'code' && codeInvalid.value)) emit('save', { ...draft.value, name: draft.value.name.trim() })
}

function confirmDelete() {
  confirmingDelete.value = false
  emit('delete')
}
</script>

<template>
  <form class="editor" novalidate data-testid="layout-editor" @submit.prevent="save">
    <div class="mode">
      <SettingsModeSwitch v-model="mode" />
    </div>

    <template v-if="mode === 'code'">
      <SettingsCard>
        <SettingsCodeView
          kind="layout"
          label="The layout"
          :value="draft"
          :schema="customLayoutInputSchema"
          :checks="codeProblems"
          @update="draft = $event as CustomLayoutInput"
          @invalid="codeInvalid = $event"
        />
        <p v-if="saved" class="sd-hint" data-testid="layout-id">
          Its id is <code>{{ saved.id }}</code>, which the HTTP API and Home Assistant use to show it.
        </p>
      </SettingsCard>
      <SettingsCard>
        <div class="switch" role="group" aria-label="Arrangement for">
          <button
            v-for="orientation in (['landscape', 'portrait'] as const)"
            :key="orientation"
            type="button"
            class="seg"
            :aria-pressed="which === orientation"
            :data-testid="`switch-${orientation}`"
            @click="which = orientation"
          >
            {{ orientation === 'landscape' ? 'Landscape' : 'Portrait' }}
          </button>
        </div>
        <LayoutPreview :arrangement="arrangement" :orientation="which" />
      </SettingsCard>
    </template>

    <template v-else>
      <SettingsCard>
        <div class="sd-field">
          <label :for="`${id}-name`" class="sd-label">Name</label>
          <input
            :id="`${id}-name`"
            v-model="draft.name"
            class="sd-input"
            type="text"
            autocomplete="off"
            placeholder="Kitchen"
            :aria-invalid="nameError ? 'true' : undefined"
            :aria-describedby="nameError ? `${id}-name-error` : undefined"
            data-testid="layout-name"
          >
          <p v-if="nameError" :id="`${id}-name-error`" class="sd-error" data-testid="layout-name-error">
            Name {{ nameError }}
          </p>
          <p v-if="saved" class="sd-hint" data-testid="layout-id">
            Its id is <code>{{ saved.id }}</code>, which the HTTP API and Home Assistant use to show it.
          </p>
        </div>

        <div class="sd-field">
          <span :id="`${id}-shows`" class="sd-label">Shows</span>
          <div class="chips" role="group" :aria-labelledby="`${id}-shows`">
            <button
              v-for="component in offeredComponents(draft)"
              :key="component"
              type="button"
              class="chip"
              :aria-pressed="components.includes(component)"
              :disabled="toggleDisabled(component)"
              :data-testid="`toggle-${component}`"
              @click="toggle(component)"
            >
              {{ COMPONENT_LABELS[component] }}
              <span v-if="component === 'photo' && !photosConfigured && !components.includes('photo')" class="not-set-up">Not set up</span>
            </button>
          </div>
        </div>
      </SettingsCard>

      <SettingsCard>
        <div class="switch" role="group" aria-label="Arrangement for">
          <button
            v-for="orientation in (['landscape', 'portrait'] as const)"
            :key="orientation"
            type="button"
            class="seg"
            :aria-pressed="which === orientation"
            :data-testid="`switch-${orientation}`"
            @click="which = orientation"
          >
            {{ orientation === 'landscape' ? 'Landscape' : 'Portrait' }}
          </button>
        </div>

        <LayoutPreview
          :arrangement="arrangement"
          :orientation="which"
          :selected="selected"
          interactive
          @select="picked = $event"
        />
        <p class="sd-hint">
          Tap a pane, then move or resize it. Raise a pane to float it on a layer over the others (up to {{ MAX_LAYOUT_LAYERS }}), on a grid of {{ LAYER_COLUMNS }} by {{ LAYER_ROWS }} cells. A wall shows the landscape or the portrait arrangement, whichever way up it is.
        </p>

        <div class="controls" role="group" :aria-label="`Move and resize the ${COMPONENT_LABELS[selected]} pane`" data-testid="pane-controls">
          <p class="selection">
            <strong>{{ COMPONENT_LABELS[selected] }}</strong>
            <span data-testid="pane-place">{{ placeLabel }}</span>
          </p>

          <div class="group" role="group" aria-label="Move">
            <button
              v-for="move_ in MOVES"
              :key="move_.direction"
              type="button"
              class="icon"
              :aria-label="`Move ${COMPONENT_LABELS[selected]} ${move_.word}`"
              :title="`Move ${move_.word}`"
              :disabled="cannotMove(move_.direction)"
              :data-testid="`move-${move_.direction}`"
              @click="move(move_.direction)"
            >
              <AppIcon :icon="move_.icon" :size="22" />
            </button>
          </div>

          <template v-if="paneAt">
            <div class="group" role="group" aria-label="Width">
              <span class="group-label">Width {{ paneSize }}</span>
              <button type="button" class="icon" :aria-label="`Make ${COMPONENT_LABELS[selected]} narrower`" title="Narrower" :disabled="paneSize <= 1" data-testid="narrower" @click="resizeWidth(-1)">
                <AppIcon :icon="Minus" :size="22" />
              </button>
              <button type="button" class="icon" :aria-label="`Make ${COMPONENT_LABELS[selected]} wider`" title="Wider" :disabled="paneSize >= 4" data-testid="wider" @click="resizeWidth(1)">
                <AppIcon :icon="Plus" :size="22" />
              </button>
            </div>

            <div class="group" role="group" aria-label="Row height">
              <span class="group-label">Row height {{ rowSize }}</span>
              <button type="button" class="icon" aria-label="Make the row shorter" title="Shorter" :disabled="rowSize <= 1" data-testid="shorter" @click="resizeHeight(-1)">
                <AppIcon :icon="Minus" :size="22" />
              </button>
              <button type="button" class="icon" aria-label="Make the row taller" title="Taller" :disabled="rowSize >= 4" data-testid="taller" @click="resizeHeight(1)">
                <AppIcon :icon="Plus" :size="22" />
              </button>
            </div>

            <div v-if="rowCount > 1" class="group" role="group" aria-label="Row order">
              <span class="group-label">Row</span>
              <button type="button" class="icon" aria-label="Move the row up" title="Row up" :disabled="paneAt.row === 0" data-testid="row-up" @click="shiftRow('up')">
                <AppIcon :icon="ArrowUp" :size="22" />
              </button>
              <button type="button" class="icon" aria-label="Move the row down" title="Row down" :disabled="paneAt.row === rowCount - 1" data-testid="row-down" @click="shiftRow('down')">
                <AppIcon :icon="ArrowDown" :size="22" />
              </button>
            </div>
          </template>
          <template v-else-if="tile">
            <div class="group" role="group" aria-label="Width">
              <span class="group-label">Width {{ tile.width }}/{{ LAYER_COLUMNS }}</span>
              <button type="button" class="icon" :aria-label="`Make ${COMPONENT_LABELS[selected]} narrower`" title="Narrower" :disabled="resizedTile('width', -1) === draft" data-testid="narrower" @click="sizeTile('width', -1)">
                <AppIcon :icon="Minus" :size="22" />
              </button>
              <button type="button" class="icon" :aria-label="`Make ${COMPONENT_LABELS[selected]} wider`" title="Wider" :disabled="resizedTile('width', 1) === draft" data-testid="wider" @click="sizeTile('width', 1)">
                <AppIcon :icon="Plus" :size="22" />
              </button>
            </div>

            <div class="group" role="group" aria-label="Height">
              <span class="group-label">Height {{ tile.height }}/{{ LAYER_ROWS }}</span>
              <button type="button" class="icon" :aria-label="`Make ${COMPONENT_LABELS[selected]} shorter`" title="Shorter" :disabled="resizedTile('height', -1) === draft" data-testid="shorter" @click="sizeTile('height', -1)">
                <AppIcon :icon="Minus" :size="22" />
              </button>
              <button type="button" class="icon" :aria-label="`Make ${COMPONENT_LABELS[selected]} taller`" title="Taller" :disabled="resizedTile('height', 1) === draft" data-testid="taller" @click="sizeTile('height', 1)">
                <AppIcon :icon="Plus" :size="22" />
              </button>
            </div>
          </template>

          <div class="group" role="group" aria-label="Layer">
            <span class="group-label" data-testid="layer-label">{{ layer === 0 ? 'Rows' : `Layer ${layer}` }}</span>
            <button type="button" class="icon" :aria-label="layer === 1 ? `Put ${COMPONENT_LABELS[selected]} back in the rows` : `Lower ${COMPONENT_LABELS[selected]} a layer`" title="Lower" :disabled="layered(-1) === draft" data-testid="layer-down" @click="shiftLayer(-1)">
              <AppIcon :icon="SendToBack" :size="22" />
            </button>
            <button type="button" class="icon" :aria-label="layer === 0 ? `Float ${COMPONENT_LABELS[selected]} on a layer over the rows` : `Raise ${COMPONENT_LABELS[selected]} a layer`" title="Raise" :disabled="layered(1) === draft" data-testid="layer-up" @click="shiftLayer(1)">
              <AppIcon :icon="BringToFront" :size="22" />
            </button>
          </div>
        </div>

        <div v-if="gridShape" class="controls grid-controls" role="group" :aria-label="`${gridShape.name} for ${which}`" data-testid="grid-controls">
          <p class="selection">
            <strong>{{ gridShape.name }}</strong>
            <span>{{ which }} only, {{ fullMonth ? 'as many rows as the month needs' : `${gridShape.rows} × ${gridShape.columns}` }}</span>
          </p>

          <div v-if="!fullMonth" class="group" role="group" aria-label="Rows">
            <span class="group-label" data-testid="grid-rows">Rows {{ gridShape.rows }}</span>
            <button type="button" class="icon" :aria-label="`Fewer rows in the ${which} ${gridShape.noun}`" title="Fewer rows" :disabled="gridShape.rows <= gridShape.minRows" data-testid="rows-fewer" @click="gridRows(-1)">
              <AppIcon :icon="Minus" :size="22" />
            </button>
            <button type="button" class="icon" :aria-label="`More rows in the ${which} ${gridShape.noun}`" title="More rows" :disabled="gridShape.rows >= gridShape.maxRows" data-testid="rows-more" @click="gridRows(1)">
              <AppIcon :icon="Plus" :size="22" />
            </button>
          </div>

          <div v-if="!fullMonth" class="group" role="group" aria-label="Columns">
            <span class="group-label" data-testid="grid-columns">Columns {{ gridShape.columns }}</span>
            <button type="button" class="icon" :aria-label="`Fewer columns in the ${which} ${gridShape.noun}`" title="Fewer columns" :disabled="gridShape.columns <= gridShape.minColumns" data-testid="columns-fewer" @click="gridColumns(-1)">
              <AppIcon :icon="Minus" :size="22" />
            </button>
            <button type="button" class="icon" :aria-label="`More columns in the ${which} ${gridShape.noun}`" title="More columns" :disabled="gridShape.columns >= gridShape.maxColumns" data-testid="columns-more" @click="gridColumns(1)">
              <AppIcon :icon="Plus" :size="22" />
            </button>
          </div>

          <div v-if="dayGrid" class="group starts" role="group" aria-label="Starts">
            <span class="group-label">Starts</span>
            <div class="switch">
              <button
                v-for="start in DAY_GRID_STARTS"
                :key="start"
                type="button"
                class="seg"
                :aria-pressed="dayGrid.start === start"
                :data-testid="`start-${start}`"
                @click="gridStart(start)"
              >
                {{ START_LABELS[start] }}
              </button>
            </div>
          </div>
        </div>

        <div v-if="optionKeys.length > 0 || cornerKeys.length > 0" class="controls option-controls" role="group" :aria-label="`Display options for the ${COMPONENT_LABELS[selected]} pane`" data-testid="option-controls">
          <p class="selection">
            <strong>Display</strong>
            <span>{{ COMPONENT_LABELS[selected] }}, both orientations</span>
          </p>
          <div v-if="styled" class="group styles" role="group" aria-label="Style">
            <span class="group-label">Style</span>
            <div class="switch">
              <button
                v-for="choice in PANE_STYLES"
                :key="choice"
                type="button"
                class="seg"
                :aria-pressed="optionValues.style === choice"
                :data-testid="`style-${choice}`"
                @click="pickStyle(choice)"
              >
                {{ PANE_STYLE_LABELS[choice] }}
              </button>
            </div>
          </div>
          <div v-if="selected === 'photo'" class="group cards" role="group" aria-label="Overlays" data-testid="overlay-style">
            <span class="group-label">Overlays</span>
            <div class="switch">
              <button
                v-for="choice in CARD_STYLES"
                :key="choice"
                type="button"
                class="seg"
                :aria-pressed="optionValues.overlay_style === choice"
                :data-testid="`overlay_style-${choice}`"
                @click="pickCardStyle('overlay_style', choice)"
              >
                {{ CARD_STYLE_LABELS[choice] }}
              </button>
            </div>
          </div>
          <div v-if="dayCount" class="group" role="group" aria-label="Days">
            <span class="group-label" data-testid="week-days">Days {{ dayCount.days }}</span>
            <button type="button" class="icon" aria-label="Fewer days" title="Fewer days" :disabled="dayCount.days <= dayCount.min" data-testid="days-fewer" @click="changeDays(-1)">
              <AppIcon :icon="Minus" :size="22" />
            </button>
            <button type="button" class="icon" aria-label="More days" title="More days" :disabled="dayCount.days >= dayCount.max" data-testid="days-more" @click="changeDays(1)">
              <AppIcon :icon="Plus" :size="22" />
            </button>
          </div>
          <div class="chips">
            <button
              v-for="key in optionKeys"
              :key="key"
              type="button"
              class="chip"
              :aria-pressed="optionValues[key]"
              :disabled="paneOptionDisabled(key, optionValues, layoutDayGrids(draft))"
              :data-testid="`option-${key}`"
              @click="toggleOption(key)"
            >
              {{ paneOptionLabel(selected, key) }}
            </button>
          </div>
          <div v-if="cornerKeys.length > 0" class="corners">
            <label v-if="selected === 'photo' && photoFeeds" class="group corner" data-testid="photo-feed">
              <span class="group-label">Photos from</span>
              <span class="sd-select">
                <select :value="feedIndex" class="sd-input" data-testid="option-photo_feed" @change="pickFeed(($event.target as HTMLSelectElement).value)">
                  <option v-for="(option, index) in feedOptions" :key="option.value ?? ''" :value="index">
                    {{ option.label }}
                  </option>
                </select>
                <AppIcon :icon="ChevronDown" :size="22" />
              </span>
            </label>
            <label v-for="key in cornerKeys" :key="key" class="group corner" :data-testid="`corner-${key}`">
              <span class="group-label">{{ PANE_CORNER_LABELS[key] }}</span>
              <span class="sd-select">
                <select
                  :value="optionValues[key]"
                  class="sd-input"
                  :disabled="paneCornerDisabled(key, optionValues)"
                  :data-testid="`option-${key}`"
                  @change="pickCorner(key, ($event.target as HTMLSelectElement).value)"
                >
                  <option v-for="corner in OVERLAY_CORNERS" :key="corner" :value="corner">
                    {{ OVERLAY_CORNER_LABELS[corner] }}
                  </option>
                </select>
                <AppIcon :icon="ChevronDown" :size="22" />
              </span>
            </label>
          </div>
          <div v-if="sizeKeys.length > 0" class="corners sizes" data-testid="overlay-sizes">
            <label v-for="key in sizeKeys" :key="key" class="group corner" :data-testid="`size-${key}`">
              <span class="group-label">{{ PANE_SIZE_LABELS[key] }}</span>
              <span class="sd-select">
                <select
                  :value="optionValues[key]"
                  class="sd-input"
                  :disabled="paneSizeDisabled(key, optionValues)"
                  :data-testid="`option-${key}`"
                  @change="pickSize(key, ($event.target as HTMLSelectElement).value)"
                >
                  <option v-for="size in OVERLAY_SIZES" :key="size" :value="size">
                    {{ OVERLAY_SIZE_LABELS[size] }}
                  </option>
                </select>
                <AppIcon :icon="ChevronDown" :size="22" />
              </span>
            </label>
          </div>
          <div v-if="selected === 'photo'" class="corners time-animation" data-testid="time-animation">
            <label class="group corner">
              <span class="group-label">Time animation</span>
              <span class="sd-select">
                <select
                  :value="optionValues.time_animation"
                  class="sd-input"
                  :disabled="!optionValues.show_time"
                  data-testid="option-time_animation"
                  @change="pickTimeAnimation(($event.target as HTMLSelectElement).value)"
                >
                  <option v-for="choice in TIME_ANIMATIONS" :key="choice" :value="choice">
                    {{ TIME_ANIMATION_LABELS[choice] }}
                  </option>
                </select>
                <AppIcon :icon="ChevronDown" :size="22" />
              </span>
            </label>
            <div v-if="optionValues.show_time" class="group">
              <span class="time-sample" :class="optionValues.overlay_style" :style="layoutFontStyle(draft.fonts)" data-testid="time-sample">
                <AnimatedTime :time="sampleTime" :animation="optionValues.time_animation" :blink="optionValues.blink_colon" />
              </span>
              <button type="button" class="icon" aria-label="Play the time animation" title="Play" :disabled="optionValues.time_animation === 'none'" data-testid="play-time-animation" @click="playSample">
                <AppIcon :icon="Play" :size="22" />
              </button>
            </div>
          </div>
          <p class="sd-hint option-hint">
            These apply to the landscape and the portrait arrangement alike.<template v-if="optionKeys.includes('start_today')">
              Start from today puts today first, in place of the first day of the week.
            </template><template v-if="cornerKeys.length > 0">
              Moving walks round the corners so none is lit for ever; two in the same corner share one pill.
            </template><template v-if="selected === 'photo'">
              Overlays sit on the theme's tile colour or on dark blurred glass.
            </template><template v-if="sizeKeys.length > 0">
              M is the standard size.
            </template><template v-if="selected === 'photo'">
              The time animation is how its digits change, and a blinking colon is on for a second, then off for a second.
            </template><template v-if="selected === 'photo' && photoFeeds">
              Default photos come from whatever the display is set to.
            </template>
          </p>
        </div>

        <div v-if="isTilesComponent(selected) && tiles" class="controls option-controls" role="group" aria-label="Tiles to show" data-testid="tile-choice">
          <p class="selection">
            <strong>Tiles to show</strong>
            <span>Both orientations</span>
          </p>
          <button type="button" class="sd-switch" role="switch" :aria-checked="chosenTiles === null" data-testid="tiles-every" @click="toggleEveryTile">
            <span class="track"><span class="knob" /></span>
            {{ severalTilesPanes ? 'Every tile not picked in another Tiles pane' : 'Every tile' }}
          </button>
          <div v-if="chosenTiles !== null" class="chips" data-testid="tile-chips">
            <button
              v-for="choice in tiles"
              :key="choice.id"
              type="button"
              class="chip"
              :aria-pressed="chosenTiles.includes(choice.id)"
              :data-testid="`tile-choice-${choice.id}`"
              @click="toggleTile(choice.id)"
            >
              {{ choice.label }}
            </button>
            <button
              v-for="missing in missingTiles"
              :key="missing"
              type="button"
              class="chip"
              aria-pressed="true"
              :title="`No tile has the id ${missing} any more`"
              :data-testid="`tile-choice-${missing}`"
              @click="toggleTile(missing)"
            >
              {{ missing }} (deleted)
            </button>
          </div>
          <p v-if="chosenTiles !== null && tilesError" class="sd-error option-hint" data-testid="tile-choice-error">
            Choose at least one tile, or switch on {{ severalTilesPanes ? 'the switch above' : 'Every tile' }}.
          </p>
          <p v-else-if="tiles.length === 0" class="sd-hint option-hint" data-testid="tile-choice-none">
            There are no tiles yet. Make them on Settings › Tiles.
          </p>
          <p v-else class="sd-hint option-hint">
            {{ chosenTiles === null ? severalTilesPanes ? 'The pane draws the tiles that no other Tiles pane of this layout picked.' : 'The pane draws every tile set up for the display.' : 'The pane draws only the tiles picked here.' }} Each tile still shows only on the displays it is set for and while its conditions hold, in the order of your tiles below. To put some tiles in another place, switch on {{ severalTilesPanes ? 'another Tiles pane' : 'Tiles 2' }} under Shows.
          </p>
        </div>

        <div v-if="isTilesComponent(selected) && tiles" class="controls option-controls" role="group" aria-label="How the tiles look" data-testid="tile-look">
          <p class="selection">
            <strong>How the tiles look</strong>
            <span>Both orientations</span>
          </p>
          <div class="group cards" role="group" aria-label="Cards" data-testid="tiles-card-style">
            <span class="group-label">Cards</span>
            <div class="switch">
              <button
                v-for="choice in CARD_STYLES"
                :key="choice"
                type="button"
                class="seg"
                :aria-pressed="tilesLook.card_style === choice"
                :data-testid="`card_style-${choice}`"
                @click="pickCardStyle('card_style', choice)"
              >
                {{ CARD_STYLE_LABELS[choice] }}
              </button>
            </div>
          </div>
          <label class="group corner" data-testid="tiles-size">
            <span class="group-label">Size</span>
            <span class="sd-select">
              <select :value="tilesLook.tile_size" class="sd-input" data-testid="option-tile_size" @change="pickTilesLook('tile_size', ($event.target as HTMLSelectElement).value as OverlaySize)">
                <option v-for="size in OVERLAY_SIZES" :key="size" :value="size">
                  {{ OVERLAY_SIZE_LABELS[size] }}
                </option>
              </select>
              <AppIcon :icon="ChevronDown" :size="22" />
            </span>
          </label>
          <div class="opacities">
            <label class="group opacity" data-testid="tiles-background">
              <span class="group-label">Background</span>
              <input type="range" min="0" max="100" step="5" :value="tilesLook.background_opacity" :disabled="!tilesFloat" data-testid="option-background_opacity" @input="pickTilesLook('background_opacity', percent($event))">
              <output>{{ tilesLook.background_opacity }}%</output>
            </label>
            <label class="group opacity" data-testid="tiles-foreground">
              <span class="group-label">Foreground</span>
              <input type="range" min="0" max="100" step="5" :value="tilesLook.foreground_opacity" data-testid="option-foreground_opacity" @input="pickTilesLook('foreground_opacity', percent($event))">
              <output>{{ tilesLook.foreground_opacity }}%</output>
            </label>
          </div>
          <p class="sd-hint option-hint">
            Cards are the theme's tile colour or dark blurred glass, like the photo's overlays. {{ tileSizeNote(tilesLook.tile_size) }} Background is the pane's own ground, seen when the pane floats on a layer{{ tilesFloat ? '' : ' (put it on a layer to fade it)' }}; at 0% only the cards float. Foreground fades everything on the pane.
          </p>
          <ul v-if="styledTiles.length > 0" class="tile-styles" data-testid="tile-styles">
            <li v-for="choice in styledTiles" :key="choice.id" class="tile-style" :data-testid="`tile-style-${choice.id}`">
              <strong class="tile-name">{{ choice.label }}</strong>
              <label class="group">
                <span class="sd-select">
                  <select
                    :value="tilesLook.tile_styles[choice.id]?.size ?? ''"
                    class="sd-input"
                    :aria-label="`Size of ${choice.label}`"
                    :data-testid="`tile-style-${choice.id}-size`"
                    @change="pickTileStyle(choice.id, 'size', (($event.target as HTMLSelectElement).value || null) as OverlaySize | null)"
                  >
                    <option value="">
                      Pane's ({{ OVERLAY_SIZE_LABELS[tilesLook.tile_size] }})
                    </option>
                    <option v-for="size in OVERLAY_SIZES" :key="size" :value="size">
                      {{ OVERLAY_SIZE_LABELS[size] }}
                    </option>
                  </select>
                  <AppIcon :icon="ChevronDown" :size="22" />
                </span>
              </label>
              <label class="group opacity">
                <span class="group-label">Background</span>
                <input type="range" min="0" max="100" step="5" :value="tilesLook.tile_styles[choice.id]?.background_opacity ?? 100" :data-testid="`tile-style-${choice.id}-background`" @input="pickTileStyle(choice.id, 'background_opacity', percent($event))">
                <output>{{ tilesLook.tile_styles[choice.id]?.background_opacity ?? 100 }}%</output>
              </label>
              <label class="group opacity">
                <span class="group-label">Foreground</span>
                <input type="range" min="0" max="100" step="5" :value="tilesLook.tile_styles[choice.id]?.foreground_opacity ?? 100" :data-testid="`tile-style-${choice.id}-foreground`" @input="pickTileStyle(choice.id, 'foreground_opacity', percent($event))">
                <output>{{ tilesLook.tile_styles[choice.id]?.foreground_opacity ?? 100 }}%</output>
              </label>
            </li>
          </ul>
          <p v-if="styledTiles.length > 0" class="sd-hint option-hint">
            Each tile can have its own size. Its background is its card, and its foreground is its icon, label and value.
          </p>
        </div>

        <SettingsPillButton v-if="which === 'portrait'" data-testid="reset-portrait" @click="draft = resetPortrait(draft)">
          <AppIcon :icon="RotateCcw" :size="20" />
          Start again from landscape
        </SettingsPillButton>
      </SettingsCard>

      <SettingsCard v-if="fontKeysFor(components).length > 0">
        <LayoutFontPicker :fonts="draft.fonts" :components="components" @pick="(key, font) => draft = setLayoutFont(draft, key, font)" />
      </SettingsCard>
    </template>

    <SettingsNotice v-if="serverError" tone="error" data-testid="layout-server-error">
      {{ serverError }}
    </SettingsNotice>

    <div class="actions">
      <p v-if="isDirty && saved" class="unsaved" data-testid="unsaved">
        Unsaved changes
      </p>
      <div class="buttons">
        <SettingsPillButton type="submit" variant="primary" :disabled="!canSave" data-testid="layout-save">
          {{ busy === 'save' ? 'Saving…' : saved ? 'Save' : 'Add layout' }}
        </SettingsPillButton>
        <template v-if="saved">
          <SettingsPillButton class="compact" :disabled="busy !== null" data-testid="layout-duplicate" @click="emit('duplicate')">
            <AppIcon :icon="Copy" :size="20" />
            Duplicate
          </SettingsPillButton>
          <SettingsPillButton class="compact danger" :disabled="busy !== null" data-testid="layout-delete" @click="confirmingDelete = true">
            <AppIcon :icon="Trash2" :size="20" />
            Delete
          </SettingsPillButton>
        </template>
      </div>
      <div v-if="saved && displays.length > 0" class="show">
        <span v-if="displays.length > 1" class="sd-select">
          <select :value="target?.id" class="sd-input" aria-label="Show on" data-testid="show-display" @change="pickedDisplay = ($event.target as HTMLSelectElement).value">
            <option v-for="display in displays" :key="display.id" :value="display.id">
              {{ display.name }}
            </option>
          </select>
          <AppIcon :icon="ChevronDown" :size="22" />
        </span>
        <SettingsPillButton
          class="compact"
          :disabled="busy !== null || isDirty || target === null"
          :title="isDirty ? 'Save your changes first' : undefined"
          data-testid="layout-show"
          @click="target && emit('show', target.id)"
        >
          <AppIcon :icon="Monitor" :size="20" />
          Show on {{ displays.length > 1 ? 'wall' : target?.name }}
        </SettingsPillButton>
      </div>
    </div>

    <SettingsConfirmDialog
      v-if="confirmingDelete && saved"
      :title="`Delete ${saved.name}?`"
      message="It goes from the list and from every display. A wall showing it falls back to the month. This can't be undone."
      confirm-label="Delete"
      tone="danger"
      @confirm="confirmDelete"
      @cancel="confirmingDelete = false"
    />
  </form>
</template>

<style scoped>
.editor {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

.mode {
  display: flex;
  justify-content: flex-end;
  margin-bottom: -8px;
}

code {
  font-size: 0.95em;
}

.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.chip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 0 18px;
  border: 2px solid var(--line);
  border-radius: var(--radius-pill);
  background: var(--bg);
  color: var(--text);
  font: inherit;
  font-size: 16px;
  font-weight: 700;
  cursor: pointer;
  touch-action: manipulation;
}

.chip[aria-pressed='true'] {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--on-accent);
}

.chip:disabled {
  opacity: 0.6;
  cursor: default;
}

.not-set-up {
  font-size: 12px;
  font-weight: 600;
}

.switch {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 4px;
  border-radius: var(--radius-pill);
  background: var(--bg);
}

.seg {
  min-height: 44px;
  border: 0;
  border-radius: var(--radius-pill);
  background: none;
  color: var(--muted);
  font: inherit;
  font-size: 16px;
  font-weight: 700;
  cursor: pointer;
  touch-action: manipulation;
}

.seg[aria-pressed='true'] {
  background: var(--accent);
  color: var(--on-accent);
}

.controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 20px;
}

.selection {
  display: flex;
  flex: 1 0 100%;
  align-items: baseline;
  gap: 10px;
  margin: 0;
  font-size: 17px;
}

.selection span {
  color: var(--muted);
  font-size: 14px;
  font-weight: 600;
}

.grid-controls,
.option-controls {
  padding-top: 14px;
  border-top: 2px solid var(--line);
}

.option-hint {
  flex: 1 0 100%;
  margin: 0;
}

.corners {
  display: flex;
  flex: 1 0 100%;
  flex-wrap: wrap;
  gap: 12px 20px;
}

.corner {
  flex: 1 1 280px;
  min-width: 0;
}

.opacities {
  display: flex;
  flex: 1 0 100%;
  flex-wrap: wrap;
  gap: 12px 20px;
}

.opacity {
  flex: 1 1 280px;
  min-width: 0;
}

.opacity input[type='range'] {
  flex: 1;
  min-width: 0;
  height: 44px;
  margin: 0;
  accent-color: var(--accent);
}

.opacity input[type='range']:disabled {
  opacity: 0.5;
}

.opacity output {
  min-width: 3.2em;
  font-size: 15px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.tile-styles {
  display: grid;
  flex: 1 0 100%;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

/* The time as the photo frame draws it, small: on its glass (over nothing here, so darker) or on the theme's colour. */
.time-sample {
  --flip-card: #2b2826;
  --flip-hinge: rgba(0, 0, 0, 0.55);
  padding: 8px 18px;
  border-radius: var(--radius-sm);
  background: #55504b;
  color: var(--glass-text);
  font-family: var(--font-clock, var(--font-display));
  font-size: 36px;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}

.time-sample.theme {
  --flip-card: color-mix(in srgb, var(--text) 10%, var(--tile));
  --flip-hinge: var(--tile);
  background: var(--bg);
  color: var(--text);
}

/* One tile's own look: its name and size, then its two opacities. */
.tile-style {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 20px;
  align-items: center;
  padding: 10px 16px;
  border-radius: var(--radius-sm);
  background: var(--bg);
}

.tile-name {
  overflow: hidden;
  font-size: 16px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tile-style .sd-select {
  flex: 1;
  min-width: 0;
}

.corner .group-label {
  min-width: 8.5em;
}

.corner .sd-select {
  flex: 1;
  min-width: 0;
}

.starts,
.styles,
.cards {
  flex: 1 1 320px;
  min-width: 0;
}

.starts .switch,
.styles .switch,
.cards .switch {
  flex: 1;
  min-width: 0;
}

/* Display, Soft and Classic: three choices where Starts has two. */
.styles .switch {
  grid-template-columns: repeat(3, 1fr);
}

.starts .seg,
.styles .seg,
.cards .seg {
  white-space: nowrap;
  padding: 0 8px;
}

.group {
  display: flex;
  align-items: center;
  gap: 8px;
}

.group-label {
  min-width: 5.5em;
  color: var(--muted);
  font-size: 14px;
  font-weight: 700;
}

.icon {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 2px solid var(--line);
  border-radius: 50%;
  background: var(--bg);
  color: var(--text);
  cursor: pointer;
  touch-action: manipulation;
}

.icon:disabled {
  opacity: 0.4;
  cursor: default;
}

.chip:focus-visible,
.seg:focus-visible,
.icon:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 3px;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 12px;
  padding: 12px 16px;
  border-radius: 32px;
  background: var(--surface);
  box-shadow: var(--shadow-soft);
}

.buttons,
.show {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.show {
  margin-left: auto;
}

.actions .compact {
  padding: 0 14px;
  gap: 6px;
}

.actions .danger {
  border-color: var(--accent-ink);
  color: var(--accent-ink);
}

.unsaved {
  flex: 1 0 100%;
  margin: 0;
  color: var(--muted);
  font-size: 14px;
  font-weight: 700;
}

/* On a phone each tile's name, size and opacities stack. */
@media (max-width: 560px) {
  .tile-style {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
