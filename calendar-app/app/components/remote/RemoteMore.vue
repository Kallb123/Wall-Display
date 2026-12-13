<script setup lang="ts">
import { Settings } from 'lucide-vue-next'
import type { CommandInput } from '../../../shared/display'

// The "More" section: the panel's brightness, a refresh of the calendars, Show
// the wall (which works whatever the monitor says it is showing, as not every
// monitor says), a hard reload of the wall's page, the Pi's console and the way
// to the settings page.

const props = defineProps<{
  /** The brightness the wall is at, in per cent. */
  level: number
  /** Sends a command; true if the wall accepted it. */
  send: (command: CommandInput) => Promise<boolean>
}>()

// The slider shows what the finger is doing while it is down, not the state:
// a state arriving mid-drag would otherwise snatch it back. The command is
// sent when it is let go (`change`), not on every step (`input`).
const draftBrightness = ref<number | null>(null)
const brightness = computed(() => draftBrightness.value ?? props.level)

async function sendBrightness(event: Event) {
  const value = Number((event.target as HTMLInputElement).value)
  draftBrightness.value = value
  await props.send({ type: 'set_brightness', brightness: value })
  draftBrightness.value = null
}

/**
 * A button that asks the wall for something it does in its own time: it says
 * so while the command is on its way, then "Asked" for a moment, then goes
 * back. A command the wall turned away goes straight back (the page shows why).
 */
function askButton(command: CommandInput) {
  const phase = ref<'idle' | 'sending' | 'asked'>('idle')
  let timer: ReturnType<typeof setTimeout> | undefined
  onScopeDispose(() => clearTimeout(timer))

  async function ask() {
    phase.value = 'sending'
    const sent = await props.send(command)
    clearTimeout(timer)
    if (!sent) {
      phase.value = 'idle'
      return
    }
    phase.value = 'asked'
    timer = setTimeout(() => {
      phase.value = 'idle'
    }, 2500)
  }

  return { phase, ask }
}

// The sync runs on the server and takes as long as it takes.
const refresh = askButton({ type: 'refresh' })
const REFRESH_LABELS = { idle: 'Refresh calendars', sending: 'Refreshing…', asked: 'Asked' } as const

// The monitor takes a moment to switch, and may not say that it has.
const wall = askButton({ type: 'show_wall' })
const WALL_LABELS = { idle: 'Show the wall', sending: 'Showing…', asked: 'Asked' } as const

// The wall's page loads again past its caches, to pick up a new version of the app. It is gone from the socket for a few seconds while it does.
const reload = askButton({ type: 'reload' })
const RELOAD_LABELS = { idle: 'Hard reload the wall', sending: 'Reloading…', asked: 'Asked' } as const

// The Pi's own screen: a command-line login in place of the kiosk, for someone at the Pi with a keyboard, and the way back. The remote can't tell which the Pi is showing, so it offers both.
const piConsole = askButton({ type: 'set_kiosk', mode: 'console' })
const CONSOLE_LABELS = { idle: 'Console on the Pi', sending: 'Asking…', asked: 'Asked' } as const
const piKiosk = askButton({ type: 'set_kiosk', mode: 'kiosk' })
const KIOSK_LABELS = { idle: 'Back to the kiosk', sending: 'Asking…', asked: 'Asked' } as const
</script>

<template>
  <section aria-labelledby="more-title">
    <h2 id="more-title" class="label">
      More
    </h2>
    <div class="card more">
      <div class="slider-head">
        <label for="brightness" class="slider-label">Brightness</label>
        <output for="brightness" class="hint" data-testid="brightness-value">{{ brightness }}%</output>
      </div>
      <input
        id="brightness"
        type="range"
        min="0"
        max="100"
        step="1"
        :value="brightness"
        data-testid="brightness"
        @input="draftBrightness = Number(($event.target as HTMLInputElement).value)"
        @change="sendBrightness"
      >
      <button
        type="button"
        class="button"
        :disabled="refresh.phase.value === 'sending'"
        data-testid="refresh"
        @click="refresh.ask"
      >
        {{ REFRESH_LABELS[refresh.phase.value] }}
      </button>
      <button
        type="button"
        class="button"
        :disabled="wall.phase.value === 'sending'"
        data-testid="show-wall"
        @click="wall.ask"
      >
        {{ WALL_LABELS[wall.phase.value] }}
      </button>
      <button
        type="button"
        class="button"
        :disabled="reload.phase.value === 'sending'"
        data-testid="hard-reload"
        @click="reload.ask"
      >
        {{ RELOAD_LABELS[reload.phase.value] }}
      </button>
      <div class="pair">
        <button
          type="button"
          class="button"
          :disabled="piConsole.phase.value === 'sending'"
          data-testid="pi-console"
          @click="piConsole.ask"
        >
          {{ CONSOLE_LABELS[piConsole.phase.value] }}
        </button>
        <button
          type="button"
          class="button"
          :disabled="piKiosk.phase.value === 'sending'"
          data-testid="pi-kiosk"
          @click="piKiosk.ask"
        >
          {{ KIOSK_LABELS[piKiosk.phase.value] }}
        </button>
      </div>
      <NuxtLink to="/settings" class="button settings-link" data-testid="settings-link">
        <AppIcon :icon="Settings" :size="22" />
        Settings
      </NuxtLink>
    </div>
  </section>
</template>

<style scoped src="../../assets/remote-base.css"></style>

<style scoped>
.more {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 18px;
}

.slider-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}

.slider-label {
  font-size: 17px;
  font-weight: 700;
}

.slider-head .hint {
  margin: 0;
}

input[type='range'] {
  width: 100%;
  height: 44px;
  margin: 0;
  accent-color: var(--accent);
}

/* Two buttons side by side: the Pi's console and the way back. */
.pair {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

/* Less padding, so each label fits on one line on a phone. */
.pair .button {
  padding: 0 10px;
}

/* To the settings page: a link that looks like the button above it. */
.settings-link {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--text);
  text-decoration: none;
}
</style>
