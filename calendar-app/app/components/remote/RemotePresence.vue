<script setup lang="ts">
import type { CommandInput } from '../../../shared/display'
import type { PresenceStatus } from '../../../shared/presence'
import { presenceKnown } from '../../../shared/presence'
import { presenceNow, presenceStateLabel } from '~/utils/presence'

// The Presence section (presence-sensing-plan §7): the switch for "Auto
// presence" (the wall's screen follows the room) and, when the Pi has a camera
// input, the switch that lets the camera run. The page shows nothing until the
// Pi has said something about presence, so a wall with no sensor looks as it
// always did. The switches are requests: the state arrives on the socket for
// auto presence, and the camera's answer comes from the Pi a moment after the
// command, so the camera switch shows what was asked for until the route says it.

const props = defineProps<{
  /** The display whose presence this is. */
  displayId: string
  /** `auto_presence` in the display's state. */
  autoPresence: boolean
  /** Sends a command; true if the wall accepted it. */
  send: (command: CommandInput) => Promise<boolean>
}>()

const { data, reload } = usePolledFetch<PresenceStatus>(`/api/displays/${encodeURIComponent(props.displayId)}/presence`, 10_000)

const known = computed(() => presenceKnown(data.value))
const fused = computed(() => data.value ? presenceNow(data.value) : null)

const autoHint = computed(() => fused.value === null ? 'Turns the screen off when nobody is there' : presenceStateLabel(fused.value))

/** The camera value just asked for, shown until the Pi has answered. */
const asked = ref<'on' | 'off' | null>(null)
const camera = computed(() => asked.value ?? data.value?.camera ?? null)

// The Pi's answer is the end of the wait; if it never comes, give up and show what it last said.
watch(() => data.value?.camera, (now) => {
  if (now === asked.value) asked.value = null
})

let reloadTimer: ReturnType<typeof setTimeout> | undefined
let giveUpTimer: ReturnType<typeof setTimeout> | undefined
onScopeDispose(() => {
  clearTimeout(reloadTimer)
  clearTimeout(giveUpTimer)
})

async function toggleCamera() {
  const next = camera.value === 'on' ? 'off' : 'on'
  asked.value = next
  clearTimeout(reloadTimer)
  clearTimeout(giveUpTimer)
  const sent = await props.send({ type: 'set_presence_camera', on: next === 'on' })
  if (!sent) {
    asked.value = null
    return
  }
  // The Pi normally answers within a second.
  reloadTimer = setTimeout(reload, 1500)
  giveUpTimer = setTimeout(() => {
    asked.value = null
  }, 6000)
}
</script>

<template>
  <section v-if="known" aria-labelledby="presence-title" data-testid="presence-section">
    <h2 id="presence-title" class="label">
      Presence
    </h2>
    <div class="card presence">
      <div class="row">
        <div class="text">
          <p id="auto-presence-label" class="title">
            Auto presence
          </p>
          <p class="hint" data-testid="auto-presence-state">
            {{ autoHint }}
          </p>
        </div>
        <button
          type="button"
          class="switch"
          role="switch"
          :aria-checked="autoPresence"
          aria-labelledby="auto-presence-label"
          data-testid="auto-presence-toggle"
          @click="send({ type: 'set_auto_presence', auto_presence: !autoPresence })"
        >
          <span class="track"><span class="knob" /></span>
        </button>
      </div>

      <div v-if="camera !== null" class="row">
        <div class="text">
          <p id="presence-camera-label" class="title">
            Camera
          </p>
          <p class="hint" data-testid="camera-state">
            {{ camera === 'on' ? 'Used to tell if someone is there. Frames never leave the Pi.' : 'Off. The other sensors decide.' }}
          </p>
        </div>
        <button
          type="button"
          class="switch"
          role="switch"
          :aria-checked="camera === 'on'"
          aria-labelledby="presence-camera-label"
          data-testid="camera-toggle"
          @click="toggleCamera"
        >
          <span class="track"><span class="knob" /></span>
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped src="../../assets/remote-base.css"></style>

<style scoped>
.presence {
  display: flex;
  flex-direction: column;
  padding: 6px 16px 6px 18px;
}

.row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 10px 0;
}

.row + .row {
  border-top: 2px solid var(--line);
}

.text {
  flex: 1;
  min-width: 0;
}

.title {
  margin: 0;
  font-size: 19px;
  font-weight: 700;
}

/* The same switch as the screen card's: the button is the 44 px target, the track inside it is what is drawn. */
.switch {
  display: grid;
  flex: none;
  place-items: center;
  width: 68px;
  height: 48px;
}

.track {
  position: relative;
  width: 56px;
  height: 32px;
  border-radius: 999px;
  background: var(--line);
  transition: background 0.2s ease;
}

.knob {
  position: absolute;
  top: 4px;
  left: 4px;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--muted);
  transition: transform 0.2s ease, background 0.2s ease;
}

.switch[aria-checked='true'] .track {
  background: var(--accent);
}

.switch[aria-checked='true'] .knob {
  background: var(--on-accent);
  transform: translateX(24px);
}
</style>
