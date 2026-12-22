<script setup lang="ts">
import { ArrowDown, ArrowUp, ChevronDown, Plus, Trash2 } from 'lucide-vue-next'
import type { HomeAssistantFeatureSettings } from '../../../shared/settings'
import { sameJson } from '../../../shared/same-json'
import { triggerBodySchema } from '../../../shared/triggers'
import type { TriggerBody, TriggerSettings } from '../../../shared/triggers'
import {
  TRIGGER_ACTION_CHOICES,
  blankActionFields,
  blankTriggerDraft,
  eventDataReads,
  moved,
  toggleDisplay,
  triggerAction,
  triggerActionLabel,
  triggerBody,
  triggerDraftFrom,
} from '~/utils/setupEditors'
import type { TriggerActionChoice } from '~/utils/setupEditors'
import '~/assets/special-days-form.css'
import '~/assets/setup-editors.css'

// One trigger on the Home Assistant tab (issue 207), to add or to edit: what in Home
// Assistant it waits for (an entity changing state, or an event), the displays
// it acts on, and its actions in order. The form adds the common actions; the
// Code view writes any command, as YAML or JSON. A save listens at once.

const props = defineProps<{
  trigger: TriggerSettings | null
  settings: HomeAssistantFeatureSettings
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{
  saved: [settings: HomeAssistantFeatureSettings, note?: string]
  cancel: []
}>()

const write = useSettingsWrite<HomeAssistantFeatureSettings>(props.pin)
const removal = useSettingsWrite<HomeAssistantFeatureSettings>(props.pin)
const draft = ref(props.trigger ? triggerDraftFrom(props.trigger) : blankTriggerDraft())
const id = ref('')
const confirmRemove = ref(false)
const { mode } = useEditorMode()
const codeInvalid = ref(false)
const ids = { id: useId(), kind: useId(), entities: useId(), from: useId(), to: useId(), event: useId(), data: useId(), choice: useId(), camera: useId(), seconds: useId(), layout: useId(), text: useId(), ttl: useId(), brightness: useId() }

const isNew = computed(() => props.trigger === null)
const body = computed(() => triggerBody(draft.value))
const dirty = computed(() => props.trigger ? !sameJson(body.value, triggerBody(triggerDraftFrom(props.trigger))) : true)
const errors = computed(() => write.fieldErrors.value)
const all = computed(() => props.settings.displays.map(display => display.id))
const cameraName = (cameraId: string) => props.settings.cameras.find(camera => camera.id === cameraId)?.name ?? cameraId
const { choices: layoutOptions, nameOf } = useLayoutLibrary()
const layoutName = (layout: string) => nameOf({ view: 'custom', layout })
const dataReads = computed(() => eventDataReads(draft.value.eventData))
/** What the server said about `when` and the fields inside it. */
const whenError = (field: string) => errors.value[`when.${field}`]
const actionErrors = computed(() => Object.entries(errors.value).filter(([key]) => key.startsWith('actions[')).map(([key, text]) => `Action ${Number(/^actions\[(\d+)\]/.exec(key)?.[1] ?? 0) + 1}: ${text}`))
/** The server's problems for the Code view, by path. */
const codeChecks = computed(() => Object.entries(errors.value).map(([key, text]) => `${key}: ${text}`))

// Adding an action
const choice = ref<TriggerActionChoice>(props.settings.cameras.length > 0 ? 'set_camera' : 'set_screen_on')
const fields = ref(blankActionFields(props.settings.cameras[0]?.id))

function addAction() {
  draft.value = { ...draft.value, actions: [...draft.value.actions, triggerAction(choice.value, fields.value)] }
  fields.value = blankActionFields(props.settings.cameras[0]?.id)
}

function moveAction(index: number, by: -1 | 1) {
  draft.value = { ...draft.value, actions: moved(draft.value.actions, index, by) }
}

function removeAction(index: number) {
  draft.value = { ...draft.value, actions: draft.value.actions.filter((_, i) => i !== index) }
}

function toggle(displayId: string) {
  draft.value = { ...draft.value, displays: toggleDisplay(draft.value.displays, displayId, all.value) }
}

function fromCode(value: unknown) {
  draft.value = triggerDraftFrom(value as TriggerBody)
}

async function save() {
  if (mode.value === 'code' && codeInvalid.value) return
  if (props.trigger) {
    const triggerId = props.trigger.id
    await write.run(
      headers => $fetch<HomeAssistantFeatureSettings>(`/api/settings/triggers/${encodeURIComponent(triggerId)}`, { method: 'PUT', body: body.value, headers }),
      (answer) => {
        emit('saved', answer)
        const saved = answer.triggers.find(trigger => trigger.id === triggerId)
        if (saved) draft.value = triggerDraftFrom(saved)
      },
      'Saved. It listens for the new one straight away.',
    )
  } else {
    const triggerId = id.value.trim()
    await write.run(
      headers => $fetch<HomeAssistantFeatureSettings>('/api/settings/triggers', { method: 'POST', body: { id: triggerId, ...body.value }, headers }),
      answer => emit('saved', answer, `Added the trigger ${triggerId}. It listens straight away.`),
      'Added.',
    )
  }
}

function discard() {
  draft.value = props.trigger ? triggerDraftFrom(props.trigger) : blankTriggerDraft()
  write.clear()
}

async function remove() {
  confirmRemove.value = false
  if (!props.trigger) return
  const triggerId = props.trigger.id
  await removal.run(
    headers => $fetch<HomeAssistantFeatureSettings>(`/api/settings/triggers/${encodeURIComponent(triggerId)}`, { method: 'DELETE', headers }),
    answer => emit('saved', answer, `Removed the trigger ${triggerId}.`),
    'Removed.',
  )
}

function onId(event: Event) {
  id.value = (event.target as HTMLInputElement).value
}
</script>

<template>
  <form class="se-form se-panel" :aria-label="trigger ? `Trigger ${trigger.id}` : 'Add trigger'" novalidate data-testid="trigger-form" @submit.prevent="save">
    <div v-if="isNew" class="sd-field">
      <label :for="ids.id" class="sd-label">Id</label>
      <input :id="ids.id" class="sd-input se-mono" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="doorbell" :value="id" :aria-invalid="errors.id !== undefined" data-testid="trigger-id" @input="onId">
      <p v-if="errors.id" class="sd-error" data-testid="field-error">
        Id {{ errors.id }}
      </p>
      <p v-else class="sd-hint">
        Lowercase letters, digits and hyphens. It can't be changed once the trigger is added.
      </p>
    </div>

    <div class="mode">
      <SettingsModeSwitch v-model="mode" />
    </div>

    <template v-if="mode === 'code'">
      <SettingsCodeView
        kind="trigger"
        label="The trigger"
        :value="body"
        :schema="triggerBodySchema"
        :checks="codeChecks"
        @update="fromCode"
        @invalid="codeInvalid = $event"
      />
    </template>
    <template v-else>
      <fieldset class="se-form group">
        <legend class="subhead">
          When
        </legend>
        <div class="sd-pills" role="radiogroup" aria-label="What it waits for">
          <label class="sd-pill">
            <input v-model="draft.kind" type="radio" value="state" data-testid="trigger-kind-state">
            <span class="face">An entity changes</span>
          </label>
          <label class="sd-pill">
            <input v-model="draft.kind" type="radio" value="event" data-testid="trigger-kind-event">
            <span class="face">An event fires</span>
          </label>
        </div>
        <template v-if="draft.kind === 'state'">
          <div class="sd-field">
            <label :for="ids.entities" class="sd-label">Entities</label>
            <input :id="ids.entities" v-model="draft.entityIds" class="sd-input se-mono" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="binary_sensor.front_doorbell" :aria-invalid="whenError('entity_id') !== undefined" data-testid="trigger-entities">
            <p v-if="whenError('entity_id') ?? errors['when.entity_id[0]']" class="sd-error" data-testid="field-error">
              Entities {{ whenError('entity_id') ?? errors['when.entity_id[0]'] }}
            </p>
            <p v-else class="sd-hint">
              One or more, separated by commas. Any of them changing sets it off.
            </p>
          </div>
          <div class="se-grid">
            <div class="sd-field">
              <label :for="ids.from" class="sd-label">From</label>
              <input :id="ids.from" v-model="draft.from" class="sd-input se-mono" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="Any state" :aria-invalid="whenError('from') !== undefined" data-testid="trigger-from">
              <p v-if="whenError('from')" class="sd-error" data-testid="field-error">
                From {{ whenError('from') }}
              </p>
            </div>
            <div class="sd-field">
              <label :for="ids.to" class="sd-label">To</label>
              <input :id="ids.to" v-model="draft.to" class="sd-input se-mono" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="Any state" :aria-invalid="whenError('to') !== undefined" data-testid="trigger-to">
              <p v-if="whenError('to')" class="sd-error" data-testid="field-error">
                To {{ whenError('to') }}
              </p>
            </div>
          </div>
          <p class="sd-hint">
            States such as on or open, separated by commas. Left blank, any state.
          </p>
        </template>
        <template v-else>
          <div class="se-grid">
            <div class="sd-field">
              <label :for="ids.event" class="sd-label">Event type</label>
              <input :id="ids.event" v-model="draft.eventType" class="sd-input se-mono" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="doorbell_pressed" :aria-invalid="whenError('event_type') !== undefined" data-testid="trigger-event">
              <p v-if="whenError('event_type')" class="sd-error" data-testid="field-error">
                Event type {{ whenError('event_type') }}
              </p>
            </div>
            <div class="sd-field">
              <label :for="ids.data" class="sd-label">Event data</label>
              <input :id="ids.data" v-model="draft.eventData" class="sd-input se-mono" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder='{"device": "front"}' :aria-invalid="!dataReads || whenError('event_data') !== undefined" data-testid="trigger-data">
              <p v-if="!dataReads" class="sd-error" data-testid="field-error">
                Event data must be a JSON object, such as {"device": "front"}
              </p>
              <p v-else-if="whenError('event_data')" class="sd-error" data-testid="field-error">
                Event data {{ whenError('event_data') }}
              </p>
              <p v-else class="sd-hint">
                Optional: what the event's data must contain.
              </p>
            </div>
          </div>
        </template>
        <p v-if="errors.when" class="sd-error" data-testid="field-error">
          {{ errors.when }}
        </p>
      </fieldset>

      <fieldset class="se-ticks group">
        <legend class="subhead">
          On
        </legend>
        <label v-for="display in settings.displays" :key="display.id" class="se-tick">
          <input type="checkbox" :checked="draft.displays === null || draft.displays.includes(display.id)" :data-testid="`trigger-display-${display.id}`" @change="toggle(display.id)">
          {{ display.name }}
        </label>
        <p v-if="errors.displays ?? Object.entries(errors).find(([key]) => key.startsWith('displays['))?.[1]" class="sd-error" data-testid="field-error">
          Displays {{ errors.displays ?? Object.entries(errors).find(([key]) => key.startsWith('displays['))?.[1] }}
        </p>
      </fieldset>

      <fieldset class="se-form group">
        <legend class="subhead">
          Does
        </legend>
        <p v-if="draft.actions.length === 0" class="se-none">
          No actions yet: add at least one.
        </p>
        <ol v-else class="se-list">
          <li v-for="(action, index) in draft.actions" :key="index" class="se-item action" data-testid="trigger-action">
            <span class="se-item-text">{{ triggerActionLabel(action, cameraName, layoutName) }}</span>
            <button type="button" class="se-icon-button" :aria-label="`Move action ${index + 1} up`" :disabled="index === 0" @click="moveAction(index, -1)">
              <AppIcon :icon="ArrowUp" :size="18" />
            </button>
            <button type="button" class="se-icon-button" :aria-label="`Move action ${index + 1} down`" :disabled="index === draft.actions.length - 1" @click="moveAction(index, 1)">
              <AppIcon :icon="ArrowDown" :size="18" />
            </button>
            <button type="button" class="se-icon-button" :aria-label="`Remove action ${index + 1}`" data-testid="trigger-action-remove" @click="removeAction(index)">
              <AppIcon :icon="Trash2" :size="18" />
            </button>
          </li>
        </ol>
        <p v-for="text in actionErrors" :key="text" class="sd-error" data-testid="field-error">
          {{ text }}
        </p>
        <p v-if="errors.actions" class="sd-error" data-testid="field-error">
          Actions {{ errors.actions }}
        </p>

        <div class="se-row adder">
          <div class="sd-field">
            <label :for="ids.choice" class="sd-label">Add an action</label>
            <span class="sd-select">
              <select :id="ids.choice" v-model="choice" class="sd-input" data-testid="trigger-action-choice">
                <option v-for="item in TRIGGER_ACTION_CHOICES" :key="item.type" :value="item.type" :disabled="item.type === 'set_camera' && settings.cameras.length === 0">{{ item.label }}</option>
              </select>
              <AppIcon :icon="ChevronDown" :size="20" />
            </span>
          </div>
          <template v-if="choice === 'set_camera'">
            <div class="sd-field">
              <label :for="ids.camera" class="sd-label">Camera</label>
              <span class="sd-select">
                <select :id="ids.camera" v-model="fields.camera" class="sd-input" data-testid="trigger-action-camera">
                  <option v-for="camera in settings.cameras" :key="camera.id" :value="camera.id">{{ camera.name ?? camera.id }}</option>
                </select>
                <AppIcon :icon="ChevronDown" :size="20" />
              </span>
            </div>
            <div class="sd-field">
              <label :for="ids.seconds" class="sd-label">For (seconds)</label>
              <input :id="ids.seconds" v-model="fields.seconds" class="sd-input" type="number" inputmode="numeric" min="5" max="1800" data-testid="trigger-action-seconds">
            </div>
            <label class="se-tick">
              <input v-model="fields.wake" type="checkbox" data-testid="trigger-action-wake">
              Wake the screen
            </label>
          </template>
          <div v-else-if="choice === 'set_view'" class="sd-field">
            <label :for="ids.layout" class="sd-label">Layout</label>
            <span class="sd-select">
              <select :id="ids.layout" v-model="fields.layout" class="sd-input" data-testid="trigger-action-layout">
                <option v-for="option in layoutOptions" :key="option.id" :value="option.id">{{ option.name }}</option>
              </select>
              <AppIcon :icon="ChevronDown" :size="20" />
            </span>
          </div>
          <template v-else-if="choice === 'set_overlay'">
            <div class="sd-field">
              <label :for="ids.text" class="sd-label">Message</label>
              <input :id="ids.text" v-model="fields.text" class="sd-input" autocomplete="off" data-testid="trigger-action-text">
            </div>
            <div class="sd-field">
              <label :for="ids.ttl" class="sd-label">For (seconds)</label>
              <input :id="ids.ttl" v-model="fields.ttl" class="sd-input" type="number" inputmode="numeric" min="1" placeholder="Until cleared" data-testid="trigger-action-ttl">
            </div>
          </template>
          <div v-else-if="choice === 'set_brightness'" class="sd-field">
            <label :for="ids.brightness" class="sd-label">Brightness %</label>
            <input :id="ids.brightness" v-model="fields.brightness" class="sd-input" type="number" inputmode="numeric" min="0" max="100" data-testid="trigger-action-brightness">
          </div>
          <SettingsPillButton data-testid="trigger-action-add" @click="addAction">
            <AppIcon :icon="Plus" :size="18" />
            Add
          </SettingsPillButton>
        </div>
        <p class="sd-hint">
          Other actions, such as running a schedule, can be written in the Code view.
        </p>
      </fieldset>
    </template>

    <SettingsNotice v-for="text in [...write.problems.value, ...removal.problems.value]" :key="text" tone="error" data-testid="trigger-problem">
      {{ text }}
    </SettingsNotice>
    <SettingsNotice v-if="write.outcome.value && !(isNew && write.outcome.value.tone === 'note')" :tone="write.outcome.value.tone" data-testid="trigger-outcome">
      {{ write.outcome.value.text }}
    </SettingsNotice>

    <div class="se-foot">
      <template v-if="trigger">
        <SettingsPreferenceActions class="se-grow" :dirty="dirty" :saving="write.saving.value" @save="save" @discard="discard" />
        <SettingsPillButton :disabled="write.saving.value || removal.saving.value" data-testid="trigger-remove" @click="confirmRemove = true">
          <AppIcon :icon="Trash2" :size="18" />
          Remove
        </SettingsPillButton>
      </template>
      <template v-else>
        <SettingsPillButton variant="primary" type="submit" :disabled="write.saving.value" data-testid="trigger-add-save">
          {{ write.saving.value ? 'Adding…' : 'Add' }}
        </SettingsPillButton>
        <SettingsPillButton :disabled="write.saving.value" data-testid="trigger-add-cancel" @click="emit('cancel')">
          Cancel
        </SettingsPillButton>
      </template>
    </div>

    <SettingsConfirmDialog
      v-if="confirmRemove && trigger"
      :title="`Remove the trigger ${trigger.id}?`"
      message="The wall stops acting on it straight away."
      confirm-label="Remove"
      tone="danger"
      @confirm="remove"
      @cancel="confirmRemove = false"
    />
  </form>
</template>

<style scoped>
.group {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.subhead {
  margin-bottom: 8px;
  padding: 0;
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 400;
}

.mode {
  display: flex;
  justify-content: flex-end;
}

.adder {
  align-items: flex-end;
}

/* On a phone the words take the whole line, and the buttons go under them. */
@media (max-width: 760px) {
  .action {
    flex-wrap: wrap;
    justify-content: flex-end;
  }

  .action .se-item-text {
    flex-basis: 100%;
  }
}
</style>
