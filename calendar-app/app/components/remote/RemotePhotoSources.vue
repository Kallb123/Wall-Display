<script setup lang="ts">
import { ImagePlus, SkipForward } from 'lucide-vue-next'
import type { CommandInput, PhotoSource } from '../../../shared/display'
import { PHOTO_SOURCE_CHOICES, SKIPPED_MS } from '~/utils/remote'

// The "Photos from" section: which source the frame draws from, and a button to
// skip to the next photo. Only shown when the server has a photo source set up.
// With sharing on it also holds the Share a photo button (PR W.2), and when there
// is no photo source it is a small "Photos" section with just that button.

const props = defineProps<{
  /** The source the wall really uses. */
  photoSource: PhotoSource | null
  /** The sources the server has set up. */
  photoSources: PhotoSource[]
  /** Whether a photo pane is showing, so "Next photo" has something to skip. */
  photosShown: boolean
  /** Sends a command; true if the wall accepted it. */
  send: (command: CommandInput) => Promise<boolean>
  /** Sharing is on (`share.enabled`), so the Share a photo button is there. */
  sharing: boolean
}>()

const emit = defineEmits<{
  setSource: [source: PhotoSource]
  /** The wall was asked for its next photo, so the history will have a new entry. */
  skipped: []
  /** Photos were picked to share: the page opens the share sheet with them. */
  share: [files: File[]]
}>()

const hasSources = computed(() => props.photoSources.length > 0)

// Shared is only offered once there are shared photos, or while it is what the wall shows, so a wall that has never had one looks as it did.
const choices = computed(() => PHOTO_SOURCE_CHOICES.filter(choice => choice.source !== 'shared' || props.photoSources.includes('shared') || props.photoSource === 'shared'))

const picker = useTemplateRef<HTMLInputElement>('picker')

function picked() {
  const input = picker.value
  if (!input) return
  const files = [...input.files ?? []]
  // So picking the same photo again still counts as a change.
  input.value = ''
  if (files.length > 0) emit('share', files)
}

const skipped = ref(false)
let skippedTimer: ReturnType<typeof setTimeout> | undefined
onScopeDispose(() => clearTimeout(skippedTimer))

async function nextPhoto() {
  const sent = await props.send({ type: 'photo_next' })
  if (!sent) return
  emit('skipped')
  // The wall changes by itself a moment later: say it was asked, then go back.
  skipped.value = true
  clearTimeout(skippedTimer)
  skippedTimer = setTimeout(() => {
    skipped.value = false
  }, SKIPPED_MS)
}
</script>

<template>
  <section aria-labelledby="photos-title" :data-testid="hasSources ? 'photos-from' : 'photos-share'">
    <h2 id="photos-title" class="label">
      {{ hasSources ? 'Photos from' : 'Photos' }}
    </h2>
    <div class="card photos">
      <div v-if="hasSources" class="segments" :class="{ wrapped: choices.length > 4 }" role="group" aria-labelledby="photos-title">
        <button
          v-for="choice in choices"
          :key="choice.source"
          type="button"
          class="segment"
          :class="{ active: photoSource === choice.source }"
          :aria-pressed="photoSource === choice.source"
          :disabled="!photoSources.includes(choice.source)"
          :data-testid="`photo-source-${choice.source}`"
          @click="emit('setSource', choice.source)"
        >
          {{ choice.label }}
          <span v-if="!photoSources.includes(choice.source)" class="not-set-up">Not set up</span>
        </button>
      </div>
      <button
        v-if="hasSources"
        type="button"
        class="button next-photo"
        :disabled="!photosShown"
        :aria-describedby="photosShown ? undefined : 'next-photo-reason'"
        aria-live="polite"
        data-testid="photo-next"
        @click="nextPhoto"
      >
        <AppIcon :icon="SkipForward" :size="22" />
        {{ skipped ? 'Skipped' : 'Next photo' }}
      </button>
      <p v-if="hasSources && !photosShown" id="next-photo-reason" class="hint reason" data-testid="photo-next-reason">
        Turn on the photo frame or the week and photo view to skip photos.
      </p>
      <template v-if="sharing">
        <button type="button" class="button next-photo" data-testid="share-photo" @click="picker?.click()">
          <AppIcon :icon="ImagePlus" :size="22" />
          Share a photo
        </button>
        <!-- Any browser's picker; the sheet it opens is the one a share to the installed remote gets. -->
        <input
          ref="picker"
          type="file"
          accept="image/*,video/*"
          multiple
          hidden
          tabindex="-1"
          aria-hidden="true"
          data-testid="share-photo-input"
          @change="picked"
        >
      </template>
    </div>
  </section>
</template>

<style scoped src="../../assets/remote-base.css"></style>

<style scoped>
.photos {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 14px;
}

/* One pill cut into a segment per source, the picked one filled in the accent like an active tile. One column each, however many sources there are, so a fourth never wraps onto a row of its own. */
.segments {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  gap: 4px;
  padding: 4px;
  border-radius: 999px;
  background: var(--bg);
}

/* Five sources don't fit in one row at 360 px, so the pill becomes two rows: three, then two, each filling its row. */
.segments.wrapped {
  grid-auto-flow: row;
  grid-template-columns: repeat(6, 1fr);
  border-radius: 28px;
}

.segments.wrapped .segment:nth-child(-n + 3) {
  grid-column: span 2;
}

.segments.wrapped .segment:nth-child(n + 4) {
  grid-column: span 3;
}

.segment {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-width: 0;
  min-height: 52px;
  padding: 4px 4px;
  border-radius: 999px;
  font-size: 16px;
  font-weight: 700;
  line-height: 1.15;
  transition: background 0.2s ease, color 0.2s ease;
}

.segment.active {
  background: var(--accent);
  color: var(--on-accent);
}

.segment:disabled {
  color: var(--muted);
}

.not-set-up {
  font-size: 12px;
  font-weight: 600;
}

.next-photo {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
}

.reason {
  margin: -6px 0 0;
  font-size: 14px;
  text-align: center;
}
</style>
