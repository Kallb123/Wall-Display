<script setup lang="ts">
import { ArrowDown, ArrowUp, Gauge, Pencil, Plus, Trash2 } from 'lucide-vue-next'
import { MAX_TILES } from '../../../shared/tiles'
import type { SavedTile, TileBodyInput, TileCheck, TilesResponse } from '../../../shared/tiles'
import { requestFailure } from '~/utils/remote'
import { SERVER_UNREACHABLE } from '~/utils/settings'
import { writeFailure } from '~/utils/specialDayEditor'
import { conditionSummary, previewTile, tileDraftOf, tileSummary } from '~/utils/tileEditor'
import TileCard from '../views/TileCard.vue'
import TileEditor from './TileEditor.vue'

// The tiles, on the Layouts tab (issue 73): the Home Assistant tiles, in the order the wall
// draws them, each a card with its preview and what it reads, when it shows
// and where. They can be added, edited, moved up and down, and deleted, behind
// the shared PIN like the rest of settings. One tile is edited at a time, in a
// form that replaces its card (or comes first for a new one). The list is read
// every 15 seconds, and again after each write.

const emit = defineEmits<{ changed: [tiles: SavedTile[]] }>()

const { data: response, failed, reload } = usePolledFetch<TilesResponse>('/api/tiles', 15_000)

const pin = usePinRequest(SERVER_UNREACHABLE)

/** What is open: a tile's id, `new`, or nothing. */
const editing = ref<string | 'new' | null>(null)
const busy = ref(false)
const serverError = ref<string | null>(null)
const note = ref<{ tone: 'note' | 'error', text: string } | null>(null)
const deleting = ref<SavedTile | null>(null)

const tiles = computed(() => response.value?.tiles ?? [])
watch(tiles, now => emit('changed', now))
const editedTile = computed(() => editing.value && editing.value !== 'new' ? tiles.value.find(tile => tile.id === editing.value) ?? null : null)
const displayNames = computed(() => new Map((response.value?.displays ?? []).map(display => [display.id, display.name])))
const full = computed(() => tiles.value.length >= MAX_TILES)

function open(which: string | 'new') {
  note.value = null
  serverError.value = null
  editing.value = which
}

function close() {
  editing.value = null
  serverError.value = null
}

const encode = encodeURIComponent

/** Saves the tile open in the editor: a new one, or the changes to a saved one. A refusal is worded under the form. */
async function save(input: TileBodyInput) {
  if (busy.value) return
  busy.value = true
  serverError.value = null
  const id = editedTile.value?.id ?? null
  try {
    const done = await pin.guard(headers => $fetch<SavedTile>(id ? `/api/tiles/${encode(id)}` : '/api/tiles', { method: id ? 'PUT' : 'POST', headers, body: input }), () => save(input))
    if (done) {
      editing.value = null
      note.value = { tone: 'note', text: id ? `Saved ${done.value.label}.` : `Added ${done.value.label}.` }
      await reload()
    }
  } catch (caught) {
    serverError.value = writeFailure(caught, 'The server couldn\'t save the tile')
  } finally {
    busy.value = false
  }
}

async function remove() {
  const tile = deleting.value
  if (!tile || busy.value) return
  busy.value = true
  try {
    const done = await pin.guard(headers => $fetch(`/api/tiles/${encode(tile.id)}`, { method: 'DELETE', headers }), remove)
    if (done) {
      deleting.value = null
      note.value = { tone: 'note', text: `Deleted ${tile.label}.` }
      await reload()
    }
  } catch (caught) {
    deleting.value = null
    note.value = { tone: 'error', text: writeFailure(caught, 'The server couldn\'t delete the tile') }
  } finally {
    busy.value = false
  }
}

/** Swaps a tile with the one above (-1) or below (1) it. */
async function move(index: number, by: -1 | 1) {
  const ids = tiles.value.map(tile => tile.id)
  const other = index + by
  if (busy.value || other < 0 || other >= ids.length) return
  ;[ids[index], ids[other]] = [ids[other]!, ids[index]!]
  busy.value = true
  note.value = null
  try {
    const done = await pin.guard(headers => $fetch<SavedTile[]>('/api/tiles', { method: 'PUT', headers, body: { ids } }), () => move(index, by))
    if (done) {
      // Shown at once, before the next poll.
      if (response.value) response.value = { ...response.value, tiles: done.value }
      await reload()
    }
  } catch (caught) {
    note.value = { tone: 'error', text: writeFailure(caught, 'The server couldn\'t move the tile') }
    await reload()
  } finally {
    busy.value = false
  }
}

/** Reads an entity for the editor's preview, behind the PIN. */
async function check(entityId: string, attribute: string | undefined): Promise<{ check: TileCheck } | { error: string } | null> {
  try {
    const done = await pin.guard(headers => $fetch<TileCheck>('/api/tiles/check', { method: 'POST', headers, body: { entity_id: entityId, ...(attribute && { attribute }) } }), () => Promise.resolve())
    return done ? { check: done.value } : null
  } catch (caught) {
    const { status, message } = requestFailure(caught)
    if (status === null) return { error: SERVER_UNREACHABLE }
    return { error: message ? message[0]!.toUpperCase() + message.slice(1) : 'Home Assistant couldn\'t be read' }
  }
}

const now = useNow(30_000)
/** A card's preview: the tile as drawn, with the server's last reading of its entity (none before one). */
const cardPreview = (tile: SavedTile) => previewTile(tileDraftOf(tile), response.value?.readings[tile.entity_id] ?? null, now.value)
</script>

<template>
  <section class="tiles" aria-labelledby="tiles-title" data-testid="tiles-manager">
    <header class="top">
      <div class="titles">
        <h2 id="tiles-title" class="title">
          Your tiles
        </h2>
        <p class="intro">
          Home Assistant values on the wall, such as the temperature outside, in the order the wall draws them. Put a Tiles pane in a layout to show them. Each can show only at certain times, or only while a value is above or below a threshold.
        </p>
      </div>
      <SettingsPillButton variant="primary" :disabled="!response || editing === 'new' || full" data-testid="new-tile" @click="open('new')">
        <AppIcon :icon="Plus" :size="20" />
        New tile
      </SettingsPillButton>
    </header>

    <SettingsNotice v-if="note" :tone="note.tone" data-testid="tiles-note">
      {{ note.text }}
    </SettingsNotice>
    <SettingsNotice v-if="failed && !response" tone="error" data-testid="tiles-unreachable">
      {{ SERVER_UNREACHABLE }}
    </SettingsNotice>
    <SettingsNotice v-if="response && !response.homeassistant" tone="note" data-testid="tiles-no-ha">
      Home Assistant isn't set up, so the tiles are kept but nothing reads them. Set it up on the Home Assistant tab.
    </SettingsNotice>
    <p v-if="full" class="full" data-testid="tiles-full">
      There can be at most {{ MAX_TILES }} tiles.
    </p>

    <template v-if="response">
      <TileEditor
        v-if="editing === 'new'"
        :tile="null"
        :displays="response.displays"
        :homeassistant="response.homeassistant"
        :check="check"
        :busy="busy"
        :server-error="serverError"
        @save="save"
        @cancel="close"
      />

      <template v-for="(tile, index) in tiles" :key="tile.id">
        <TileEditor
          v-if="editedTile && editedTile.id === tile.id"
          :tile="tile"
          :displays="response.displays"
          :homeassistant="response.homeassistant"
          :check="check"
          :busy="busy"
          :server-error="serverError"
          @save="save"
          @cancel="close"
        />
        <SettingsCard v-else :data-tile="tile.id" data-testid="tile-card">
          <div class="tile-row">
            <div class="sample" aria-hidden="true">
              <div class="scaled">
                <TileCard :tile="cardPreview(tile)" />
              </div>
            </div>
            <div class="about">
              <h3 class="name" data-testid="tile-card-label">
                {{ tile.label }}
              </h3>
              <p class="facts" data-testid="tile-card-summary">
                <span v-for="(part, at) in tileSummary(tile, displayNames)" :key="at" class="fact">{{ part }}</span>
              </p>
              <p v-if="response.chosen_by[tile.id]" class="chosen" data-testid="tile-card-chosen">
                Picked by {{ response.chosen_by[tile.id]!.length === 1 ? 'layout' : 'layouts' }} {{ response.chosen_by[tile.id]!.join(', ') }}
              </p>
              <ul v-if="tile.conditions.length > 0" class="conditions" data-testid="tile-card-conditions">
                <li v-for="(condition, at) in tile.conditions" :key="at">
                  {{ conditionSummary(condition, tile) }}
                </li>
              </ul>
            </div>
            <div class="buttons">
              <div class="order">
                <button type="button" class="tool" :disabled="busy || index === 0" :aria-label="`Move ${tile.label} up`" data-testid="tile-up" @click="move(index, -1)">
                  <AppIcon :icon="ArrowUp" :size="20" />
                </button>
                <button type="button" class="tool" :disabled="busy || index === tiles.length - 1" :aria-label="`Move ${tile.label} down`" data-testid="tile-down" @click="move(index, 1)">
                  <AppIcon :icon="ArrowDown" :size="20" />
                </button>
              </div>
              <SettingsPillButton :disabled="busy" :aria-label="`Edit ${tile.label}`" data-testid="tile-edit" @click="open(tile.id)">
                <AppIcon :icon="Pencil" :size="20" />
                Edit
              </SettingsPillButton>
              <SettingsPillButton :disabled="busy" :aria-label="`Delete ${tile.label}`" data-testid="tile-delete" @click="deleting = tile">
                <AppIcon :icon="Trash2" :size="20" />
                Delete
              </SettingsPillButton>
            </div>
          </div>
        </SettingsCard>
      </template>

      <SettingsPlaceholder v-if="tiles.length === 0 && editing !== 'new'" :icon="Gauge" title="No tiles yet" data-testid="tiles-empty">
        A tile shows one Home Assistant entity on the wall, such as the temperature outside or whether the washing is done. It can show only at certain times, or only when a value passes a threshold.
      </SettingsPlaceholder>
    </template>

    <SettingsConfirmDialog
      v-if="deleting"
      title="Delete this tile?"
      :message="`${deleting.label} will be deleted, and the walls stop showing it.`"
      confirm-label="Delete"
      tone="danger"
      :busy="busy"
      @confirm="remove"
      @cancel="deleting = null"
    />

    <SettingsPinDialog
      v-if="pin.pinNeeded.value"
      :message="pin.pinMessage.value"
      :checking="pin.checkingPin.value"
      @submit="pin.submitPin"
      @cancel="pin.cancelPin"
    />
  </section>
</template>

<style scoped>
.tiles {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 24px;
}

.titles {
  flex: 1;
  min-width: 260px;
}

.title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 32px;
  font-weight: 400;
  line-height: 1.1;
}

.intro {
  margin: 6px 0 0;
  color: var(--muted);
  font-size: 16px;
  font-weight: 500;
}

.full {
  margin: 0;
  color: var(--muted);
  font-size: 15px;
  font-weight: 600;
}

.tile-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px 24px;
}

.sample {
  display: flex;
  flex: none;
  justify-content: center;
  width: 220px;
  overflow: hidden;
  padding: 12px;
  border-radius: 20px;
  background: var(--bg);
}

.scaled {
  display: flex;
  justify-content: center;
  max-width: 400%;
  zoom: 0.25;
}

.about {
  flex: 1;
  min-width: 220px;
}

.name {
  margin: 0;
  overflow-wrap: anywhere;
  font-family: var(--font-display);
  font-size: 28px;
  font-weight: 400;
  line-height: 1.1;
}

.facts {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  margin: 6px 0 0;
  color: var(--muted);
  font-size: 14px;
  font-weight: 600;
}

.fact {
  overflow-wrap: anywhere;
}

.chosen {
  margin: 6px 0 0;
  color: var(--muted);
  font-size: 14px;
  font-weight: 600;
}

.conditions {
  margin: 8px 0 0;
  padding-left: 20px;
  font-size: 15px;
  font-weight: 600;
}

.buttons {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.order {
  display: flex;
  gap: 2px;
}

.tool {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border: 0;
  border-radius: 50%;
  background: none;
  color: var(--text);
  cursor: pointer;
  touch-action: manipulation;
}

.tool:hover:not(:disabled) {
  background: var(--bg);
}

.tool:disabled {
  opacity: 0.35;
  cursor: default;
}

.tool:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}
</style>
