<script setup lang="ts">
import type { PresenceStatus } from '../../../shared/presence'
import { presenceKnown } from '../../../shared/presence'
import {
  presenceAgeLabel,
  presenceCameraLabel,
  presenceChip,
  presenceInputExtras,
  presenceInputHealth,
  presenceInputState,
  presenceModeLabel,
  presenceNow,
  presenceStale,
} from '~/utils/presence'

// What the Pi agent says about presence, on a display's card (presence-sensing-plan
// §7): the fused answer and why, then each sensor on its own, and the camera
// switch. Read-only: the agent's YAML is where sensors are set up, and the
// remote has the switches. It says nothing at all until the Pi has spoken
// (no MQTT, no presence sensor, or nothing heard yet), so a display without
// one looks as it always did.

const props = defineProps<{
  /** The display whose presence this is. */
  displayId: string
}>()

const { data } = usePolledFetch<PresenceStatus>(`/api/displays/${encodeURIComponent(props.displayId)}/presence`, 5_000)

const known = computed(() => presenceKnown(data.value))
const detail = computed(() => data.value?.detail ?? null)
const stale = computed(() => detail.value !== null && presenceStale(detail.value))
const staleMinutes = computed(() => Math.floor((detail.value?.age_seconds ?? 0) / 60))
// The mode only matters when there is something to combine.
const showMode = computed(() => (detail.value?.inputs.length ?? 0) > 1)
</script>

<template>
  <section v-if="known && data" class="panel" aria-label="Presence" data-testid="display-presence">
    <h3 class="subhead">
      Presence
    </h3>

    <div class="summary">
      <SettingsStatusChip :status="presenceChip(presenceNow(data))" data-testid="presence-state" />
      <p v-if="detail" class="reason" data-testid="presence-reason">
        {{ detail.reason }}
      </p>
      <p v-else class="reason" data-testid="presence-waiting">
        Waiting for the Pi's details
      </p>
      <p v-if="detail && showMode" class="mode" data-testid="presence-mode">
        Combined: {{ presenceModeLabel(detail.mode) }}
      </p>
    </div>

    <SettingsNotice v-if="detail?.failed" tone="error" class="notice" data-testid="presence-failed">
      Every sensor has failed, so the last state stands.
    </SettingsNotice>
    <SettingsNotice v-if="detail && stale" tone="error" class="notice" data-testid="presence-stale">
      No word from the Pi for {{ staleMinutes }} {{ staleMinutes === 1 ? 'minute' : 'minutes' }}. The agent may be down.
    </SettingsNotice>

    <ul v-if="detail" class="inputs">
      <li v-for="input in detail.inputs" :key="input.id" class="input" data-testid="presence-input" :data-input="input.id">
        <div class="line">
          <code class="id">{{ input.id }}</code>
          <span class="answer" data-testid="presence-input-state">{{ presenceInputState(input.present) }}</span>
          <span class="health" :data-ok="input.healthy && !input.blind" data-testid="presence-input-health">{{ presenceInputHealth(input) }}</span>
        </div>
        <p v-if="presenceInputExtras(input).length" class="extras" data-testid="presence-input-extras">
          {{ presenceInputExtras(input).join(' · ') }}
        </p>
      </li>
    </ul>

    <dl v-if="data.camera !== null" class="rows">
      <div class="row">
        <dt>Camera</dt>
        <dd data-testid="presence-camera">
          {{ presenceCameraLabel(data.camera) }}
        </dd>
      </div>
    </dl>

    <p v-if="detail && !stale" class="age" data-testid="presence-age">
      {{ presenceAgeLabel(detail) }}
    </p>
  </section>
</template>

<style scoped>
/* The same panel as the Connections and On the wall now panels beside it. */
.panel {
  padding: 20px 24px;
  border-radius: 24px;
  background: var(--bg);
}

.subhead {
  margin: 0 0 8px;
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 400;
}

.summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 16px;
  padding-bottom: 8px;
}

.reason,
.mode,
.age,
.extras {
  margin: 0;
}

/* The reason takes the rest of the line, and drops under the chip when it doesn't fit. */
.reason {
  flex: 1;
  min-width: 200px;
  overflow-wrap: anywhere;
  font-size: 17px;
  font-weight: 600;
}

.mode,
.age,
.extras {
  color: var(--muted);
  font-size: 15px;
  font-weight: 700;
}

.mode {
  flex-basis: 100%;
}

.notice {
  margin-bottom: 8px;
}

.inputs {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.input {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-height: 48px;
  padding: 8px 0;
  border-top: 2px solid var(--line);
}

.line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
}

.id {
  padding: 2px 12px;
  border-radius: var(--radius-pill);
  background: var(--surface);
  font-family: inherit;
  font-size: 14px;
  font-weight: 700;
}

.answer {
  font-size: 17px;
  font-weight: 700;
}

/* Something is wrong with the sensor: the accent's ink, so it never relies on the word alone. */
.health {
  margin-left: auto;
  color: var(--accent-ink);
  font-size: 15px;
  font-weight: 700;
}

.health[data-ok='true'] {
  color: var(--muted);
}

.rows {
  display: flex;
  flex-direction: column;
  margin: 0;
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 48px;
  padding: 6px 0;
  border-top: 2px solid var(--line);
}

dt {
  color: var(--muted);
  font-size: 15px;
  font-weight: 700;
}

dd {
  min-width: 0;
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  text-align: right;
}

.age {
  padding-top: 8px;
  border-top: 2px solid var(--line);
}
</style>
