<script setup lang="ts">
import { Play, Repeat, Trash2 } from 'lucide-vue-next'
import type { SharedPhotoSummary, SharedPhotosStatus } from '../../../shared/sharing'
import type { ChipStatus } from '~/utils/settings'
import { clipLength } from '~/utils/photoHistory'
import { requestFailure } from '~/utils/remote'
import { SERVER_UNREACHABLE, fullDateTime, sharedSummary } from '~/utils/settings'
import { writeFailure } from '~/utils/specialDayEditor'

// "Shared" on Settings → Photos (architecture §7.6): the photos people have
// shared to the wall from a phone, newest first, with a delete button on each.
// It reads GET /api/shared every 15 seconds, and again after a delete, which
// goes behind the shared PIN like the tab's other writes. The section is there
// whenever sharing is on, with or without a photos block, and says nothing at
// all when the server has no such route or sharing is off, so the tab is as it
// was. How long photos are kept and held on the wall is set in the config, and
// only shown here.

const timezone = useWallTimezone()
const { data: status, reload } = usePolledFetch<SharedPhotosStatus>('/api/shared', 15_000)

const pin = usePinRequest(SERVER_UNREACHABLE)

const busy = ref(false)
const deleting = ref<SharedPhotoSummary | null>(null)
const note = ref<{ tone: 'note' | 'error', text: string } | null>(null)

const ON_THE_WALL: ChipStatus = { label: 'On the wall', tone: 'ok', detail: null }

const sharedOn = (iso: string) => `Shared ${fullDateTime(iso, timezone.value)}`

async function remove() {
  const photo = deleting.value
  if (!photo || busy.value) return
  busy.value = true
  try {
    const done = await pin.guard(headers => $fetch(`/api/shared/${photo.id}`, { method: 'DELETE', headers }), remove)
    if (done) {
      deleting.value = null
      note.value = { tone: 'note', text: 'Deleted the photo.' }
      await reload()
    }
  } catch (caught) {
    deleting.value = null
    // Already gone (deleted on another device, or kept for too long): the list says so once it has been read again.
    if (requestFailure(caught).status === 404) {
      note.value = null
      await reload()
    } else {
      note.value = { tone: 'error', text: writeFailure(caught, 'The server couldn\'t delete the photo') }
    }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section v-if="status?.enabled" class="shared" aria-labelledby="shared-title" data-testid="shared-section">
    <header class="top">
      <h2 id="shared-title" class="title">
        Shared
      </h2>
      <p class="summary" data-testid="shared-summary">
        {{ sharedSummary(status) }}
      </p>
    </header>

    <SettingsNotice v-if="note" :tone="note.tone" data-testid="shared-note">
      {{ note.text }}
    </SettingsNotice>

    <p v-if="status.photos.length === 0" class="empty" data-testid="shared-empty">
      Photos shared to the wall will be listed here.
    </p>

    <ul v-else class="grid" data-testid="shared-list">
      <li v-for="photo in status.photos" :key="photo.id" class="tile" :data-photo="photo.id" data-testid="shared-photo">
        <!-- A video or an animation gets the photo history's mark; a photo has none, so it looks as it always did. -->
        <div v-if="photo.kind !== 'photo'" class="clip">
          <img class="picture" :src="photo.url" :alt="photo.caption ?? (photo.kind === 'video' ? 'A shared video' : 'A shared photo')" :width="photo.width" :height="photo.height" loading="lazy">
          <span class="mark" :data-kind="photo.kind" data-testid="shared-mark">
            <AppIcon :icon="photo.kind === 'video' ? Play : Repeat" :size="12" />
            <template v-if="photo.kind === 'video' && photo.duration_ms !== null">{{ clipLength(photo.duration_ms) }}</template>
            <span v-else class="sr-only">{{ photo.kind === 'video' ? 'Video' : 'Animation' }}</span>
          </span>
        </div>
        <img v-else class="picture" :src="photo.url" :alt="photo.caption ?? 'A shared photo'" :width="photo.width" :height="photo.height" loading="lazy">
        <p v-if="photo.caption" class="caption" data-testid="shared-caption">
          {{ photo.caption }}
        </p>
        <p class="when" data-testid="shared-when">
          {{ sharedOn(photo.shared_at) }}
        </p>
        <SettingsStatusChip v-if="photo.on_show" :status="ON_THE_WALL" class="chip" data-testid="shared-on-show" />
        <SettingsPillButton class="delete" :disabled="busy" :aria-label="`Delete ${photo.caption ?? 'this photo'}`" data-testid="shared-delete" @click="deleting = photo">
          <AppIcon :icon="Trash2" :size="20" />
          Delete
        </SettingsPillButton>
      </li>
    </ul>

    <SettingsConfirmDialog
      v-if="deleting"
      title="Delete this photo?"
      :message="deleting.on_show ? 'It is on the wall now, and the wall moves on without it. It is deleted from the server for good.' : 'It is deleted from the server for good, and leaves the Shared photos.'"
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
.shared {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.top {
  min-width: 0;
}

.title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 32px;
  font-weight: 400;
  line-height: 1.1;
}

.summary {
  margin: 6px 0 0;
  color: var(--muted);
  font-size: 16px;
  font-weight: 500;
}

.empty {
  margin: 0;
  color: var(--muted);
  font-size: 16px;
  font-weight: 500;
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 16px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.tile {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
  padding: 14px;
  border-radius: 28px;
  background: var(--surface);
  box-shadow: var(--shadow-soft);
}

.picture {
  display: block;
  width: 100%;
  /* The width and height attributes only reserve the space; the tile's shape is the same for every picture. */
  height: auto;
  aspect-ratio: 4 / 3;
  border-radius: 18px;
  background: var(--bg);
  object-fit: cover;
}

/* A clip's poster with its mark in the corner, as on the remote's photo history. */
.clip {
  position: relative;
  width: 100%;
}

.mark {
  position: absolute;
  right: 8px;
  bottom: 8px;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgb(0 0 0 / 0.62);
  color: #fff;
  font-size: 12px;
  font-weight: 700;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.caption {
  margin: 0;
  overflow-wrap: anywhere;
  font-size: 17px;
  font-weight: 700;
}

.when {
  margin: 0;
  color: var(--muted);
  font-size: 14px;
  font-weight: 600;
}

.delete {
  margin-top: auto;
}
</style>
