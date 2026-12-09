<script setup lang="ts">
import { Power } from 'lucide-vue-next'

import type { MonitorInput } from '../../../shared/display'

// The screen card: whether the panel is on, and the switch that turns it on or
// off. When the monitor has switched to something else (one of its own apps, a
// cast), it also says so, with a button to bring the wall back. A tap is only a
// request (`toggle`, `show-wall`); the page sends it.

const props = defineProps<{
  screenOn: boolean
  /** What the monitor is showing, or null when nothing has said. */
  monitorInput: MonitorInput | null
  /** The monitor's app when the route reports one, such as "Netflix". Only means something with `other`. */
  monitorApp: string | null
}>()

const emit = defineEmits<{
  'toggle': []
  'show-wall': []
}>()

const elsewhere = computed(() => props.monitorInput === 'other')
</script>

<template>
  <section class="card screen" aria-labelledby="screen-title" data-testid="screen-card">
    <span class="power" :class="{ off: !screenOn }">
      <AppIcon :icon="Power" :size="26" />
    </span>
    <div class="screen-text">
      <h2 id="screen-title" class="screen-title">
        Screen
      </h2>
      <p class="hint" data-testid="screen-state">
        {{ screenOn ? 'On' : 'Off, panel in standby' }}
      </p>
    </div>
    <button
      type="button"
      class="switch"
      role="switch"
      :aria-checked="screenOn"
      aria-labelledby="screen-title"
      data-testid="screen-toggle"
      @click="emit('toggle')"
    >
      <span class="track"><span class="knob" /></span>
    </button>
    <div v-if="elsewhere" class="monitor" data-testid="monitor">
      <p class="hint monitor-text" data-testid="monitor-state">
        The monitor is showing {{ monitorApp ?? 'something else' }}
      </p>
      <button type="button" class="button small" data-testid="monitor-show-wall" @click="emit('show-wall')">
        Show the wall
      </button>
    </div>
  </section>
</template>

<style scoped src="../../assets/remote-base.css"></style>

<style scoped>
.screen {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
  padding: 16px 16px 16px 18px;
}

.screen-text {
  flex: 1;
  min-width: 0;
}

.monitor {
  display: flex;
  flex: 1 0 100%;
  align-items: center;
  gap: 12px;
}

.monitor-text {
  flex: 1;
  min-width: 0;
  margin: 0;
}

.screen-title {
  margin: 0;
  font-size: 19px;
  font-weight: 700;
}

/* The button is the 44 px target; the track inside it is what is drawn. */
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
