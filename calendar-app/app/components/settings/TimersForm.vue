<script setup lang="ts">
import { Plus, Trash2 } from 'lucide-vue-next'
import type { HomeAssistantFeatureSettings } from '../../../shared/settings'
import { sameJson } from '../../../shared/same-json'
import { timersBody, timersDraftFrom, toggleDisplay } from '~/utils/setupEditors'
import '~/assets/special-days-form.css'
import '~/assets/setup-editors.css'

// Kitchen timers on the Home Assistant tab (issue 207): the Home Assistant entities that
// hold them (a speaker's timers sensor or a timer helper), the displays each
// shows on, how often they are read and how long a finished one stays up.

const props = defineProps<{
  settings: HomeAssistantFeatureSettings
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [settings: HomeAssistantFeatureSettings] }>()

const write = useSettingsWrite<HomeAssistantFeatureSettings>(props.pin)
const removal = useSettingsWrite<HomeAssistantFeatureSettings>(props.pin)
const draft = ref(timersDraftFrom(props.settings.timers))
watch(() => props.settings.timers, (next) => {
  draft.value = timersDraftFrom(next)
})

const dirty = computed(() => props.settings.timers === null ? draft.value.entities.length > 0 : !sameJson(timersBody(draft.value), timersBody(timersDraftFrom(props.settings.timers))))
const all = computed(() => props.settings.displays.map(display => display.id))
const errors = computed(() => write.fieldErrors.value)
const ids = { poll: useId(), done: useId() }

function entityError(index: number): string | undefined {
  const prefix = `entities[${index}]`
  const key = Object.keys(errors.value).find(field => field === `${prefix}.entity_id` || field.startsWith(`${prefix}.displays`))
  return key === undefined ? undefined : errors.value[key]
}

function add() {
  draft.value = { ...draft.value, entities: [...draft.value.entities, { entityId: '', displays: null }] }
}

function remove(index: number) {
  draft.value = { ...draft.value, entities: draft.value.entities.filter((_, i) => i !== index) }
}

function toggle(index: number, displayId: string) {
  const entity = draft.value.entities[index]!
  entity.displays = toggleDisplay(entity.displays, displayId, all.value)
}

async function save() {
  removal.clear()
  await write.run(
    headers => $fetch<HomeAssistantFeatureSettings>('/api/settings/timers', { method: 'PUT', body: timersBody(draft.value), headers }),
    answer => emit('saved', answer),
    'Saved. The wall reads them straight away.',
  )
}

function discard() {
  draft.value = timersDraftFrom(props.settings.timers)
  write.clear()
}

async function turnOff() {
  write.clear()
  await removal.run(
    headers => $fetch<HomeAssistantFeatureSettings>('/api/settings/timers', { method: 'DELETE', headers }),
    answer => emit('saved', answer),
    'Turned off.',
  )
}
</script>

<template>
  <form class="se-form" aria-label="Kitchen timers" novalidate data-testid="timers-form" @submit.prevent="save">
    <p v-if="!settings.homeassistant" class="se-none" data-testid="timers-needs-ha">
      Needs Home Assistant: set it up above first.
    </p>
    <template v-else>
      <p v-if="draft.entities.length === 0" class="se-none" data-testid="timers-none">
        No timers show on the wall. Add an entity to show its timers.
      </p>
      <ul v-else class="se-list">
        <li v-for="(entity, index) in draft.entities" :key="index" class="entity" data-testid="timer-entity">
          <div class="se-row">
            <div class="sd-field">
              <label :for="`timer-entity-${index}`" class="sd-label">Entity</label>
              <input :id="`timer-entity-${index}`" v-model="entity.entityId" class="sd-input se-mono" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="sensor.kitchen_speaker_timers" :aria-invalid="entityError(index) !== undefined" data-testid="timer-entity-id">
            </div>
            <button type="button" class="se-icon-button" :aria-label="`Remove ${entity.entityId || 'this entity'}`" data-testid="timer-remove" @click="remove(index)">
              <AppIcon :icon="Trash2" :size="18" />
            </button>
          </div>
          <fieldset class="se-ticks">
            <legend class="sd-label">
              Shows on
            </legend>
            <label v-for="display in settings.displays" :key="display.id" class="se-tick">
              <input type="checkbox" :checked="entity.displays === null || entity.displays.includes(display.id)" :data-testid="`timer-display-${display.id}`" @change="toggle(index, display.id)">
              {{ display.name }}
            </label>
          </fieldset>
          <p v-if="entityError(index)" class="sd-error" data-testid="field-error">
            {{ entityError(index) }}
          </p>
        </li>
      </ul>
      <p v-if="errors.entities" class="sd-error" data-testid="field-error">
        Entities {{ errors.entities }}
      </p>
      <div>
        <SettingsPillButton data-testid="timer-add" @click="add">
          <AppIcon :icon="Plus" :size="18" />
          Add entity
        </SettingsPillButton>
      </div>
      <div class="sd-field">
        <label :for="ids.done" class="sd-label">A finished timer stays up (seconds)</label>
        <input :id="ids.done" v-model="draft.doneSeconds" class="sd-input" type="number" inputmode="numeric" min="0" max="600" :aria-invalid="errors.done_seconds !== undefined" data-testid="timers-done">
        <p v-if="errors.done_seconds" class="sd-error" data-testid="field-error">
          Stays up {{ errors.done_seconds }}
        </p>
      </div>
      <SettingsAdvanced about="How often they are read" :problem="errors.poll_seconds !== undefined">
        <div class="sd-field">
          <label :for="ids.poll" class="sd-label">Read every (seconds)</label>
          <input :id="ids.poll" v-model="draft.pollSeconds" class="sd-input" type="number" inputmode="numeric" min="5" :aria-invalid="errors.poll_seconds !== undefined" data-testid="timers-poll">
          <p v-if="errors.poll_seconds" class="sd-error" data-testid="field-error">
            Read every {{ errors.poll_seconds }}
          </p>
        </div>
      </SettingsAdvanced>
      <SettingsNotice v-for="text in [...write.problems.value, ...removal.problems.value]" :key="text" tone="error" data-testid="timers-problem">
        {{ text }}
      </SettingsNotice>
      <SettingsNotice v-if="write.outcome.value ?? removal.outcome.value" :tone="(write.outcome.value ?? removal.outcome.value)!.tone" data-testid="timers-outcome">
        {{ (write.outcome.value ?? removal.outcome.value)!.text }}
      </SettingsNotice>
      <div class="se-foot">
        <SettingsPreferenceActions class="se-grow" :dirty="dirty" :saving="write.saving.value" @save="save" @discard="discard" />
        <SettingsPillButton v-if="settings.timers" :disabled="removal.saving.value || write.saving.value" data-testid="timers-off" @click="turnOff">
          Turn off
        </SettingsPillButton>
      </div>
    </template>
  </form>
</template>

<style scoped>
.entity {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 0;
}
</style>
