<script setup lang="ts">
import { Play, X } from 'lucide-vue-next'
import { UNREACHABLE } from '~/composables/useRemoteCommands'
import type { useRemoteCommands } from '~/composables/useRemoteCommands'
import { requestFailure } from '~/utils/remote'
import { holdChoices, isVideoFile, SHARE_CAPTION_MAX, shareFileProblem, shareProblems, uploadShare } from '~/utils/shareUpload'

// The share sheet (PR W.2, docs/share-to-wall-plan.md §1): the photos and videos a phone
// shared to the remote, or picked with "Share a photo", with a caption and how
// long to hold them, ready to go to the wall. Nothing is sent until "Show on the
// wall"; the upload goes through the PIN guard, so a protected remote asks for the
// PIN and then sends again. The page owns the kept copy of a share and deletes it
// when this closes, either way.

const props = defineProps<{
  files: File[]
  displayId: string
  displayName: string
  /** The hold the sheet starts on, in minutes: the server's `share.hold_minutes`. */
  holdMinutes: number
  /** The remote's PIN guard, `useRemoteCommands().guard`. */
  guard: ReturnType<typeof useRemoteCommands>['guard']
}>()

const emit = defineEmits<{
  /** Cancelled, or done: the page puts the sheet away. */
  close: []
  /** The wall has the photos. */
  shown: []
}>()

/** How long "On the wall" stays before the sheet closes. */
const DONE_MS = 1500

interface Item {
  id: number
  file: File
  /** An object URL for the thumbnail, or null once the browser has failed to draw it. */
  url: string | null
}

let nextId = 0
const items = ref<Item[]>(props.files.map(file => ({ id: nextId++, file, url: URL.createObjectURL(file) })))
const chosen = computed(() => items.value.map(item => item.file))
const problems = computed(() => shareProblems(chosen.value))
const videoCount = computed(() => chosen.value.filter(isVideoFile).length)
const photoCount = computed(() => items.value.length - videoCount.value)
/** "3 photos", "1 video", or "2 photos and 1 video". */
const count = computed(() => {
  const photos = photoCount.value === 0 ? [] : [`${photoCount.value} ${photoCount.value === 1 ? 'photo' : 'photos'}`]
  const videos = videoCount.value === 0 ? [] : [`${videoCount.value} ${videoCount.value === 1 ? 'video' : 'videos'}`]
  return [...photos, ...videos].join(' and ')
})

/** A thumbnail the browser can't draw (a HEIC, or a video it can't decode, say) becomes a plain tile with the file's name. */
function undrawable(item: Item) {
  if (item.url) URL.revokeObjectURL(item.url)
  item.url = null
}

function remove(id: number) {
  const item = items.value.find(candidate => candidate.id === id)
  if (item?.url) URL.revokeObjectURL(item.url)
  items.value = items.value.filter(candidate => candidate.id !== id)
  // Nothing left to share.
  if (items.value.length === 0) emit('close')
}

const caption = ref('')
const choices = computed(() => holdChoices(props.holdMinutes))
const hold = ref<number | null>(props.holdMinutes)

type Stage = 'idle' | 'sending' | 'working' | 'done'
const stage = ref<Stage>('idle')
const percent = ref(0)
/** What the server, or the network, said went wrong. */
const failure = ref<string | null>(null)
const busy = computed(() => stage.value !== 'idle')

const status = computed(() => {
  if (stage.value === 'sending') return `Sending… ${percent.value}%`
  // A video is transcoded while the request is open, so it is what the wait is for.
  if (stage.value === 'working') return videoCount.value === 0 ? 'Putting it on the wall…' : videoCount.value === 1 ? 'Getting the video ready…' : 'Getting the videos ready…'
  if (stage.value === 'done') return 'On the wall'
  return ''
})

const abort = new AbortController()
let closeTimer: ReturnType<typeof setTimeout> | undefined
let gone = false

async function submit() {
  if (busy.value || problems.value.length > 0 || items.value.length === 0) return
  failure.value = null
  stage.value = 'sending'
  percent.value = 0
  try {
    const sent = await props.guard(headers => uploadShare(props.displayId, {
      headers,
      files: chosen.value,
      caption: caption.value.trim(),
      hold: hold.value,
      onProgress: (fraction) => {
        percent.value = Math.min(100, Math.round(fraction * 100))
      },
      onSent: () => {
        stage.value = 'working'
      },
      signal: abort.signal,
    }), submit)
    if (gone) return
    // Refused for want of a PIN: its sheet is open, and this runs again once it is accepted.
    if (!sent) {
      stage.value = 'idle'
      return
    }
    stage.value = 'done'
    emit('shown')
    closeTimer = setTimeout(() => emit('close'), DONE_MS)
  } catch (caught) {
    if (gone) return
    stage.value = 'idle'
    const { status: code, message } = requestFailure(caught)
    // The server words a refusal it means to be read (a video, a file too big); anything else is a plain failure.
    failure.value = code === null ? UNREACHABLE : code >= 400 && code < 500 && message ? message : 'The wall didn\'t accept that'
  }
}

const send = useTemplateRef<HTMLButtonElement>('send')
const dialog = useTemplateRef<HTMLElement>('dialog')

// The focus starts on the button that sends, so Enter alone shows the photos; with something to fix it starts on the sheet.
onMounted(() => (send.value && !send.value.disabled ? send.value : dialog.value)?.focus())

function cancel() {
  if (stage.value !== 'done') emit('close')
}

onBeforeUnmount(() => {
  gone = true
  clearTimeout(closeTimer)
  abort.abort()
  for (const item of items.value) if (item.url) URL.revokeObjectURL(item.url)
})
</script>

<template>
  <div class="scrim" data-testid="share-sheet" @click.self="cancel">
    <div
      ref="dialog"
      class="sheet"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-title"
      tabindex="-1"
      @keydown.esc="cancel"
    >
      <h2 id="share-title" class="sheet-title">
        Show on {{ displayName }}
      </h2>

      <p class="count" data-testid="share-count">
        {{ count }}
      </p>
      <ul class="thumbs">
        <li v-for="item in items" :key="item.id" class="thumb" :class="{ refused: shareFileProblem(item.file) !== null }" data-testid="share-thumb">
          <!-- A video's first frame, drawn by the phone from the file itself; `#t=0.1` asks for a frame past a black first one. -->
          <video v-if="item.url && isVideoFile(item.file)" :src="`${item.url}#t=0.1`" muted playsinline preload="metadata" aria-hidden="true" @error="undrawable(item)" />
          <img v-else-if="item.url" :src="item.url" alt="" @error="undrawable(item)">
          <span v-else class="plain">{{ item.file.name }}</span>
          <span v-if="item.url && isVideoFile(item.file)" class="mark" data-testid="share-thumb-mark">
            <AppIcon :icon="Play" :size="12" />
            <span class="sr-only">Video</span>
          </span>
          <button
            type="button"
            class="remove"
            :aria-label="`Remove ${item.file.name}`"
            :disabled="busy"
            data-testid="share-remove"
            @click="remove(item.id)"
          >
            <span class="badge"><AppIcon :icon="X" :size="16" /></span>
          </button>
        </li>
      </ul>

      <ul v-if="problems.length" class="problems" role="alert" data-testid="share-problems">
        <li v-for="problem in problems" :key="problem">
          {{ problem }}
        </li>
      </ul>

      <input
        v-model="caption"
        class="caption"
        type="text"
        :maxlength="SHARE_CAPTION_MAX"
        placeholder="Add a caption (optional)"
        aria-label="Caption"
        autocomplete="off"
        :disabled="busy"
        data-testid="share-caption"
      >

      <p id="share-hold-label" class="label hold-label">
        How long
      </p>
      <div class="segments" role="group" aria-labelledby="share-hold-label" :class="{ five: choices.length > 4 }">
        <button
          v-for="choice in choices"
          :key="choice.label"
          type="button"
          class="segment"
          :class="{ active: hold === choice.minutes }"
          :aria-pressed="hold === choice.minutes"
          :disabled="busy"
          :data-testid="`share-hold-${choice.minutes ?? 'until-changed'}`"
          @click="hold = choice.minutes"
        >
          {{ choice.label }}
        </button>
      </div>

      <p v-if="failure" class="problem" role="alert" data-testid="share-failure">
        {{ failure }}
      </p>
      <p class="status" role="status" data-testid="share-status">
        {{ status }}
      </p>

      <button
        ref="send"
        type="button"
        class="button primary"
        :disabled="busy || problems.length > 0"
        data-testid="share-send"
        @click="submit"
      >
        Show on the wall
      </button>
      <button type="button" class="link" :disabled="stage === 'done'" data-testid="share-cancel" @click="cancel">
        Cancel
      </button>
    </div>
  </div>
</template>

<style scoped src="../../assets/remote-base.css"></style>
<style scoped src="../../assets/remote-sheet.css"></style>

<style scoped>
.scrim {
  z-index: 5;
}

/* Twenty photos are a long sheet: it scrolls rather than leaving the screen. */
.sheet {
  max-height: 94dvh;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.sheet:focus {
  outline: none;
}

.count {
  margin: -4px 0 0;
  color: var(--muted);
  font-weight: 700;
}

.thumbs {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.thumb {
  position: relative;
  aspect-ratio: 1;
  overflow: hidden;
  border: 2px solid transparent;
  border-radius: 18px;
  background: var(--bg);
}

.thumb.refused {
  border-color: var(--accent-ink);
}

.thumb img,
.thumb video {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

/* A video's mark, as on the photo history's thumbnails: a play symbol in a pill in the corner. */
.mark {
  position: absolute;
  left: 6px;
  bottom: 6px;
  display: inline-flex;
  align-items: center;
  padding: 3px 6px;
  border-radius: 999px;
  background: rgb(0 0 0 / 0.62);
  color: #fff;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.plain {
  display: grid;
  place-items: center;
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  padding: 8px;
  color: var(--muted);
  font-size: 13px;
  font-weight: 700;
  line-height: 1.2;
  text-align: center;
  overflow-wrap: anywhere;
}

/* The tap target is the whole 44 px corner; the badge in it is the small round x. */
.remove {
  position: absolute;
  top: 0;
  right: 0;
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
}

.badge {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: var(--text);
  color: var(--bg);
}

.problems {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  color: var(--accent-ink);
  font-weight: 700;
  list-style: none;
}

.caption {
  box-sizing: border-box;
  width: 100%;
  height: 48px;
  padding: 0 20px;
  border: 2px solid var(--line);
  border-radius: 999px;
  background: var(--bg);
  font-size: 17px;
}

.caption::placeholder {
  color: var(--muted);
}

.hold-label {
  margin: 4px 0 0 4px;
  font-size: 18px;
}

.segments {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  gap: 4px;
  padding: 4px;
  border-radius: 999px;
  background: var(--bg);
}

/* With an extra choice there are five: two rows, so the words keep their size. */
.segments.five {
  grid-auto-flow: row;
  grid-template-columns: repeat(6, 1fr);
  border-radius: 28px;
}

.segments.five .segment:nth-child(-n + 3) {
  grid-column: span 2;
}

.segments.five .segment:nth-child(n + 4) {
  grid-column: span 3;
}

.segment {
  min-width: 0;
  min-height: 52px;
  padding: 4px;
  border-radius: 999px;
  font-size: 15px;
  font-weight: 700;
  line-height: 1.15;
  transition: background 0.2s ease, color 0.2s ease;
}

.segment.active {
  background: var(--accent);
  color: var(--on-accent);
}

.segment:disabled:not(.active) {
  color: var(--muted);
}

.problem {
  margin: 0;
  color: var(--accent-ink);
  font-weight: 700;
  text-align: center;
}

/* Kept in the layout when empty, so the buttons don't jump as the words come and go. */
.status {
  min-height: 1.4em;
  margin: 0;
  font-weight: 700;
  text-align: center;
}
</style>
