<script setup lang="ts">
import type { PiSettingsResult, PiSettingsStatus } from '../../../shared/piSettings'
import { piCameraInput, piInputPath } from '../../../shared/piSettings'
import type { PiCameraLightDraft } from '~/utils/piSettings'
import {
  piCameraLightChange,
  piCameraLightDraft,
  piCameraLightReset,
  piRemoteCount,
  piResultOutcome,
  piScaleProblem,
  piSourceLabel,
} from '~/utils/piSettings'

// The Pi agent's settings on a display's card (issue 219): the ones the app
// can change, sent to the agent over MQTT. The agent checks them, keeps them
// over its config file and restarts to use them. Says nothing at all until the
// agent has published its settings (no MQTT, or an agent from before this),
// so a display without one looks as it always did. Only the camera's light so
// far; the other settings join it in later steps of issue 219.

const props = defineProps<{
  displayId: string
  pin: ReturnType<typeof usePinRequest>
}>()

const url = `/api/settings/displays/${encodeURIComponent(props.displayId)}/pi`
const { data, reload } = usePolledFetch<PiSettingsStatus>(url, 5_000)
const write = useSettingsWrite<PiSettingsResult>(props.pin)
const answerProblems = ref<string[]>([])
const scope = `pi-${props.displayId}`

const state = computed(() => data.value?.state ?? null)
const camera = computed(() => state.value ? piCameraInput(state.value) : null)
const lightPath = computed(() => camera.value ? piInputPath(camera.value.id, 'light') : null)
const lightSource = computed(() => state.value && lightPath.value ? state.value.source[lightPath.value] : undefined)
const remoteCount = computed(() => state.value ? piRemoteCount(state.value) : 0)

const draft = ref<PiCameraLightDraft | null>(null)
// The form follows the agent until someone edits it; a new revision (a change from another page, or the agent back after a restart) starts it again.
const draftRevision = ref<number | null>(null)
const change = computed(() => state.value && draft.value ? piCameraLightChange(state.value, draft.value) : null)
const dirty = computed(() => change.value !== null)
watch(state, (now) => {
  if (!now) return
  if (draft.value === null || (!dirty.value && draftRevision.value !== now.revision)) {
    draft.value = piCameraLightDraft(now)
    draftRevision.value = now.revision
  }
}, { immediate: true })

const scaleProblem = computed(() => draft.value ? piScaleProblem(draft.value) : null)
const canSend = computed(() => data.value?.connected === true && state.value?.editable === true)

function discard() {
  if (state.value) draft.value = piCameraLightDraft(state.value)
  write.clear()
  answerProblems.value = []
}

async function send(body: NonNullable<typeof change.value>) {
  answerProblems.value = []
  const answered: { result?: PiSettingsResult } = {}
  const sent = await write.run(
    headers => $fetch<PiSettingsResult>(url, { method: 'PUT', body, headers }),
    (answer) => {
      answered.result = answer
    },
    '',
  )
  if (!sent || !answered.result) return
  const outcome = piResultOutcome(answered.result)
  write.outcome.value = { tone: outcome.tone, text: outcome.text }
  answerProblems.value = outcome.problems
  await reload()
}

async function save() {
  if (change.value) await send(change.value)
}

async function useFile() {
  const reset = state.value ? piCameraLightReset(state.value) : null
  if (reset) await send(reset)
}

function setOn(event: Event) {
  if (draft.value) draft.value = { ...draft.value, on: (event.target as HTMLInputElement).checked }
}

function setScale(event: Event) {
  if (draft.value) draft.value = { ...draft.value, scale: (event.target as HTMLInputElement).value }
}
</script>

<template>
  <section v-if="data && state" class="panel" aria-label="Pi agent" data-testid="display-pi">
    <h3 class="subhead">
      Pi agent
    </h3>
    <p class="line" data-testid="pi-summary">
      Version {{ state.agent_version }}<template v-if="remoteCount > 0">
        · {{ remoteCount }} {{ remoteCount === 1 ? 'setting' : 'settings' }} changed here
      </template>
    </p>

    <SettingsNotice v-if="!data.connected" tone="error" class="notice" data-testid="pi-offline">
      The Pi isn't connected, so changes can't be sent. These are its settings as it last said.
    </SettingsNotice>
    <SettingsNotice v-else-if="!state.editable" tone="error" class="notice" data-testid="pi-not-editable">
      This agent was started without its config file, so its settings can't be changed from here.
    </SettingsNotice>

    <div v-if="camera && draft" class="group" data-testid="pi-camera-light">
      <SettingsPreferenceField
        label="Light from the camera"
        :label-for="`${scope}-light-on`"
        :hint="`Estimates the room's light from the camera for auto brightness and Home Assistant. ${piSourceLabel(lightSource)}.`"
        name="camera-light"
        :scope="scope"
      >
        <label class="check">
          <input
            :id="`${scope}-light-on`"
            type="checkbox"
            :checked="draft.on"
            :disabled="!canSend || write.saving.value"
            data-testid="pi-light-on"
            @change="setOn"
          >
          Estimate the light
        </label>
      </SettingsPreferenceField>
      <SettingsPreferenceField
        v-if="draft.on"
        label="Scale"
        :label-for="`${scope}-light-scale`"
        hint="Matches the estimate to a lux meter: the meter's reading over this one's, times the scale now. Empty for 1."
        :error="scaleProblem"
        name="camera-light-scale"
        :scope="scope"
      >
        <input
          :id="`${scope}-light-scale`"
          class="sd-input"
          type="number"
          inputmode="decimal"
          step="any"
          min="0"
          :value="draft.scale"
          :disabled="!canSend || write.saving.value"
          :aria-invalid="scaleProblem !== null"
          data-testid="pi-light-scale"
          @input="setScale"
        >
      </SettingsPreferenceField>
      <SettingsPillButton v-if="lightSource === 'remote' && !dirty" :disabled="!canSend || write.saving.value" data-testid="pi-light-reset" @click="useFile">
        Use the config file's
      </SettingsPillButton>
    </div>
    <p v-else class="line" data-testid="pi-nothing">
      Nothing to change here yet for this Pi.
    </p>

    <SettingsNotice v-for="text in [...write.problems.value, ...answerProblems]" :key="text" tone="error" data-testid="pi-problem">
      {{ text }}
    </SettingsNotice>
    <SettingsNotice v-if="write.outcome.value && write.outcome.value.text" :tone="write.outcome.value.tone" data-testid="pi-outcome">
      {{ write.outcome.value.text }}
    </SettingsNotice>
    <SettingsPreferenceActions v-if="camera" :dirty="dirty" :saving="write.saving.value" class="actions" @save="save" @discard="discard" />
  </section>
</template>

<style scoped>
/* The same panel as Presence and the others beside it. */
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

.line {
  margin: 0 0 8px;
}

.notice {
  margin-bottom: 8px;
}

.group {
  display: grid;
  gap: 12px;
  justify-items: start;
}

.check {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.actions {
  margin-top: 12px;
}
</style>
