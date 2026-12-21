<script setup lang="ts">
import type { PiSettingsChange, PiSettingsResult, PiSettingsStatus } from '../../../shared/piSettings'
import { piCameraInput, piInputPath } from '../../../shared/piSettings'
import type { PiCameraLightDraft, PiDraft, PiField } from '~/utils/piSettings'
import type { PiMaskPolygon } from '~/utils/piMask'
import { piMaskChanges, piMaskOf, piMaskPath } from '~/utils/piMask'
import {
  PI_ROLES,
  piCameraLightChange,
  piCameraLightDraft,
  piCameraLightReset,
  piFieldProblem,
  piFieldsChanges,
  piFieldsDraft,
  piGroupRemotePaths,
  piGroups,
  piRemoteCount,
  piResultOutcome,
  piScaleProblem,
  piSourceLabel,
} from '~/utils/piSettings'

// The Pi agent's settings on a display's card (issue 219): the ones the app
// can change, sent to the agent over MQTT. The agent checks them, keeps them
// over its config file and restarts to use them. Says nothing at all until the
// agent has published its settings (no MQTT, or an agent from before this),
// so a display without one looks as it always did. So far the presence tuning
// and the camera (its motion, person detection, off hours, dark levels and
// light), then the button, the light sensor, the offline fallback, the
// screen and the diagnostics, and a button that restarts the agent.

const props = defineProps<{
  displayId: string
  pin: ReturnType<typeof usePinRequest>
}>()

const url = `/api/settings/displays/${encodeURIComponent(props.displayId)}/pi`
const { data, reload } = usePolledFetch<PiSettingsStatus>(url, 5_000)
const write = useSettingsWrite<PiSettingsResult>(props.pin)
const restart = useSettingsWrite<PiSettingsResult>(props.pin)
const answerProblems = ref<string[]>([])
const scope = `pi-${props.displayId}`

const state = computed(() => data.value?.state ?? null)
const camera = computed(() => state.value ? piCameraInput(state.value) : null)
const lightPath = computed(() => camera.value ? piInputPath(camera.value.id, 'light') : null)
const lightSource = computed(() => state.value && lightPath.value ? state.value.source[lightPath.value] : undefined)
const remoteCount = computed(() => state.value ? piRemoteCount(state.value) : 0)

const draft = ref<PiCameraLightDraft | null>(null)
const fields = ref<PiDraft>({})
// The form follows the agent until someone edits it; a new revision (a change from another page, or the agent back after a restart) starts it again.
const draftRevision = ref<number | null>(null)
const groups = computed(() => state.value ? piGroups(state.value, fields.value) : [])
const fieldChanges = computed(() => state.value ? piFieldsChanges(state.value, fields.value) : {})
const lightChange = computed(() => state.value && draft.value ? piCameraLightChange(state.value, draft.value) : null)
const mask = ref<PiMaskPolygon[]>([])
const maskPath = computed(() => state.value ? piMaskPath(state.value) : null)
const maskSource = computed(() => state.value && maskPath.value ? state.value.source[maskPath.value] : undefined)
const maskChange = computed(() => state.value ? piMaskChanges(state.value, mask.value) : {})
const change = computed(() => {
  if (!state.value || fieldChanges.value === null) return null
  const changes = { ...fieldChanges.value, ...lightChange.value?.changes, ...maskChange.value }
  return Object.keys(changes).length > 0 ? { base_revision: state.value.revision, changes, reset: [] as string[] } : null
})
const dirty = computed(() => change.value !== null || fieldChanges.value === null)
function startFrom(now: NonNullable<typeof state.value>) {
  draft.value = piCameraLightDraft(now)
  fields.value = piFieldsDraft(now)
  mask.value = piMaskOf(now)
  draftRevision.value = now.revision
}
watch(state, (now) => {
  if (!now) return
  if (draftRevision.value === null || (!dirty.value && draftRevision.value !== now.revision)) startFrom(now)
}, { immediate: true })

const scaleProblem = computed(() => draft.value ? piScaleProblem(draft.value) : null)
const canSend = computed(() => data.value?.connected === true && state.value?.editable === true)

function discard() {
  if (state.value) startFrom(state.value)
  write.clear()
  answerProblems.value = []
}

async function send(body: PiSettingsChange) {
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

async function restartAgent() {
  await restart.run(
    headers => $fetch<PiSettingsResult>(`${url}/restart`, { method: 'POST', headers }),
    () => {},
    'The agent is restarting. It is back in a few seconds.',
  )
}

async function save() {
  if (change.value) await send(change.value)
}

async function useFile() {
  const reset = state.value ? piCameraLightReset(state.value) : null
  if (reset) await send(reset)
}

async function useFileFor(paths: string[]) {
  if (state.value && paths.length > 0) await send({ base_revision: state.value.revision, changes: {}, reset: paths })
}

function fieldText(path: string): string {
  const value = fields.value[path]
  return typeof value === 'string' ? value : ''
}

function setField(path: string, event: Event) {
  fields.value = { ...fields.value, [path]: (event.target as HTMLInputElement | HTMLSelectElement).value }
}

function setBoolean(path: string, event: Event) {
  fields.value = { ...fields.value, [path]: (event.target as HTMLInputElement).checked ? 'true' : 'false' }
}

function windowPart(path: string, index: 0 | 1): string {
  const value = fields.value[path]
  return Array.isArray(value) ? value[index] ?? '' : ''
}

function setWindow(path: string, index: 0 | 1, event: Event) {
  const parts: [string, string] = [windowPart(path, 0), windowPart(path, 1)]
  parts[index] = (event.target as HTMLInputElement).value
  fields.value = { ...fields.value, [path]: parts }
}

function hasRole(path: string, role: string): boolean {
  const value = fields.value[path]
  return Array.isArray(value) && value.includes(role)
}

function setRole(path: string, role: string, event: Event) {
  const now = fields.value[path]
  const roles = new Set(Array.isArray(now) ? now : [])
  if ((event.target as HTMLInputElement).checked) roles.add(role)
  else roles.delete(role)
  fields.value = { ...fields.value, [path]: roles.size > 0 ? PI_ROLES.filter(item => roles.has(item)) : null }
}

function problem(field: PiField & { path: string }): string | null {
  return piFieldProblem(field, fields.value[field.path] ?? null)
}

function fieldHint(field: PiField & { path: string }): string {
  const source = state.value?.source[field.path]
  return source === 'remote' ? `${field.hint} Changed here.` : field.hint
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

    <div class="restart">
      <SettingsPillButton :disabled="!data.connected || restart.saving.value" data-testid="pi-restart" @click="restartAgent">
        {{ restart.saving.value ? 'Restarting…' : 'Restart the agent' }}
      </SettingsPillButton>
      <SettingsNotice v-if="restart.outcome.value" :tone="restart.outcome.value.tone" data-testid="pi-restart-outcome">
        {{ restart.outcome.value.text }}
      </SettingsNotice>
    </div>

    <SettingsNotice v-if="!data.connected" tone="error" class="notice" data-testid="pi-offline">
      The Pi isn't connected, so changes can't be sent. These are its settings as it last said.
    </SettingsNotice>
    <SettingsNotice v-else-if="!state.editable" tone="error" class="notice" data-testid="pi-not-editable">
      This agent was started without its config file, so its settings can't be changed from here.
    </SettingsNotice>

    <fieldset v-for="group in groups" :key="group.id" class="group" :data-testid="`pi-group-${group.id}`">
      <legend class="legend">
        {{ group.title }}
      </legend>
      <SettingsPreferenceField
        v-for="field in group.fields"
        :key="field.path"
        :label="field.label"
        :label-for="field.kind === 'roles' || field.kind === 'window' ? undefined : `${scope}-${field.path}`"
        :label-id="field.kind === 'roles' || field.kind === 'window' ? `${scope}-${field.path}-label` : undefined"
        :hint="fieldHint(field)"
        :error="problem(field)"
        :name="field.path"
        :scope="scope"
      >
        <select
          v-if="field.kind === 'choice'"
          :id="`${scope}-${field.path}`"
          class="sd-input"
          :value="fieldText(field.path)"
          :disabled="!canSend || write.saving.value"
          :data-testid="`pi-field-${field.path}`"
          @change="setField(field.path, $event)"
        >
          <option v-for="option in field.options" :key="option.value" :value="option.value">
            {{ option.label }}
          </option>
        </select>
        <div v-else-if="field.kind === 'roles'" class="roles" role="group" :aria-labelledby="`${scope}-${field.path}-label`" :data-testid="`pi-field-${field.path}`">
          <label v-for="role in PI_ROLES" :key="role" class="check">
            <input
              type="checkbox"
              :checked="hasRole(field.path, role)"
              :disabled="!canSend || write.saving.value"
              :data-testid="`pi-role-${field.path}-${role}`"
              @change="setRole(field.path, role, $event)"
            >
            {{ role }}
          </label>
        </div>
        <label v-else-if="field.kind === 'boolean'" class="check">
          <input
            :id="`${scope}-${field.path}`"
            type="checkbox"
            :checked="fieldText(field.path) === 'true'"
            :disabled="!canSend || write.saving.value"
            :data-testid="`pi-field-${field.path}`"
            @change="setBoolean(field.path, $event)"
          >
          {{ field.text }}
        </label>
        <div v-else-if="field.kind === 'window'" class="window" role="group" :aria-labelledby="`${scope}-${field.path}-label`" :data-testid="`pi-field-${field.path}`">
          <input
            class="sd-input"
            type="time"
            aria-label="From"
            :value="windowPart(field.path, 0)"
            :disabled="!canSend || write.saving.value"
            :data-testid="`pi-window-${field.path}-from`"
            @input="setWindow(field.path, 0, $event)"
          >
          <span aria-hidden="true">to</span>
          <input
            class="sd-input"
            type="time"
            aria-label="To"
            :value="windowPart(field.path, 1)"
            :disabled="!canSend || write.saving.value"
            :data-testid="`pi-window-${field.path}-to`"
            @input="setWindow(field.path, 1, $event)"
          >
        </div>
        <input
          v-else
          :id="`${scope}-${field.path}`"
          class="sd-input"
          type="number"
          :inputmode="field.integer ? 'numeric' : 'decimal'"
          :step="field.integer ? 1 : 'any'"
          :value="fieldText(field.path)"
          :disabled="!canSend || write.saving.value"
          :aria-invalid="problem(field) !== null"
          :data-testid="`pi-field-${field.path}`"
          @input="setField(field.path, $event)"
        >
      </SettingsPreferenceField>
      <SettingsPillButton
        v-if="state && piGroupRemotePaths(state, group).length > 0 && !dirty"
        :disabled="!canSend || write.saving.value"
        :data-testid="`pi-reset-${group.id}`"
        @click="useFileFor(piGroupRemotePaths(state, group))"
      >
        Use the config file's
      </SettingsPillButton>
    </fieldset>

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
    <div v-if="camera && maskPath" class="group" data-testid="pi-camera-mask">
      <SettingsPreferenceField
        label="Areas the motion ignores"
        :hint="`Movement inside these areas doesn't count as someone there, such as a window with trees outside or a television. ${piSourceLabel(maskSource)}.`"
        name="camera-mask"
        :scope="scope"
      >
        <SettingsPiMaskEditor v-model="mask" :display-id="displayId" :pin="pin" :disabled="!canSend || write.saving.value" />
      </SettingsPreferenceField>
      <SettingsPillButton v-if="maskSource === 'remote' && !dirty" :disabled="!canSend || write.saving.value" data-testid="pi-mask-reset" @click="useFileFor(maskPath ? [maskPath] : [])">
        Use the config file's
      </SettingsPillButton>
    </div>
    <p v-else-if="!camera && groups.length === 0" class="line" data-testid="pi-nothing">
      Nothing to change here yet for this Pi.
    </p>

    <SettingsNotice v-for="text in [...write.problems.value, ...answerProblems]" :key="text" tone="error" data-testid="pi-problem">
      {{ text }}
    </SettingsNotice>
    <SettingsNotice v-if="write.outcome.value && write.outcome.value.text" :tone="write.outcome.value.tone" data-testid="pi-outcome">
      {{ write.outcome.value.text }}
    </SettingsNotice>
    <SettingsPreferenceActions v-if="camera || groups.length > 0" :dirty="dirty" :saving="write.saving.value" class="actions" @save="save" @discard="discard" />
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

.restart {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  margin-bottom: 12px;
}

.notice {
  margin-bottom: 8px;
}

.group {
  display: grid;
  gap: 12px;
  justify-items: start;
}

.group + .group {
  margin-top: 16px;
}

fieldset.group {
  margin: 0;
  padding: 0;
  border: 0;
}

.legend {
  padding: 0;
  margin-bottom: 4px;
  font-weight: 600;
}

.window {
  display: flex;
  align-items: center;
  gap: 8px;
}

.roles {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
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
