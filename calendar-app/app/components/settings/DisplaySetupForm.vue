<script setup lang="ts">
import { ChevronDown } from 'lucide-vue-next'
import type { DisplaySetupStatus } from '../../../shared/settings'
import { USUAL_DEFAULT, displayWithName, photoSourceChoices, viewChoices } from '~/utils/displayEditor'
import type { DisplayDraft, OnOffChoice } from '~/utils/displayEditor'
import '~/assets/special-days-form.css'

// The fields of a display's setup, for the Add form and for a card's Setup
// panel: its name, where it starts the first time it runs (each choice can be
// left at the usual default) and its monitor. The page or panel around it owns
// the draft, the Save and what the server refused, as `errors` by body path.
// The id and "Start with the preferences of" are only for a new display.

const props = defineProps<{
  status: DisplaySetupStatus
  /** Set for a new display: its id, and the displays whose preferences it can start with. */
  adding?: { others: readonly { id: string, name: string }[] }
  /** A problem per field, by body path (`name`, `initial_state.view`, `monitor.entity_id`). */
  errors: Readonly<Record<string, string>>
  disabled?: boolean
  /** Keeps the ids of two forms on a page apart. */
  idPrefix: string
}>()

const draft = defineModel<DisplayDraft>({ required: true })

const fieldId = (name: string) => `${props.idPrefix}-${name}`
const set = (changes: Partial<DisplayDraft>) => {
  draft.value = { ...draft.value, ...changes }
}

const views = computed(() => viewChoices(props.status.photos, draft.value.view))
const sources = computed(() => photoSourceChoices(props.status.photo_sources, draft.value.photoSource))
const ON_OFF: { value: OnOffChoice, label: string }[] = [
  { value: USUAL_DEFAULT, label: 'Usual default' },
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
]
</script>

<template>
  <div class="setup-fields">
    <div class="grid">
      <div class="sd-field">
        <label :for="fieldId('name')" class="sd-label">Name</label>
        <input
          :id="fieldId('name')"
          class="sd-input"
          autocomplete="off"
          :value="draft.name"
          :disabled="disabled"
          :aria-invalid="errors.name !== undefined"
          data-testid="setup-name"
          @input="draft = displayWithName(draft, ($event.target as HTMLInputElement).value)"
        >
        <p v-if="errors.name" class="sd-error" data-testid="field-error">
          Name {{ errors.name }}
        </p>
      </div>

      <template v-if="adding">
        <div class="sd-field">
          <label :for="fieldId('id')" class="sd-label">Id</label>
          <input
            :id="fieldId('id')"
            class="sd-input id-input"
            autocomplete="off"
            autocapitalize="none"
            spellcheck="false"
            :value="draft.id"
            :disabled="disabled"
            :aria-invalid="errors.id !== undefined"
            data-testid="setup-id"
            @input="set({ id: ($event.target as HTMLInputElement).value, idEdited: true })"
          >
          <p v-if="errors.id" class="sd-error" data-testid="field-error">
            Id {{ errors.id }}
          </p>
          <p v-else class="sd-hint">
            It is in the wall's address and the MQTT topics. It can't be changed once the display is added.
          </p>
        </div>

        <div class="sd-field">
          <label :for="fieldId('copy')" class="sd-label">Start with the preferences of</label>
          <span class="sd-select">
            <select :id="fieldId('copy')" class="sd-input" :value="draft.copyFrom" :disabled="disabled" :aria-invalid="errors.copy_preferences_from !== undefined" data-testid="setup-copy" @change="set({ copyFrom: ($event.target as HTMLSelectElement).value })">
              <option value="">None (the defaults)</option>
              <option v-for="other in adding.others" :key="other.id" :value="other.id">{{ other.name }}</option>
            </select>
            <AppIcon :icon="ChevronDown" :size="20" />
          </span>
          <p v-if="errors.copy_preferences_from" class="sd-error" data-testid="field-error">
            {{ errors.copy_preferences_from }}
          </p>
          <p v-else class="sd-hint">
            Theme, style, schedule and the rest, copied once. They can be changed after.
          </p>
        </div>
      </template>
    </div>

    <fieldset class="group">
      <legend class="sd-label">
        Where it starts
      </legend>
      <p class="sd-hint">
        Used the first time the display runs, before it has any state of its own.
      </p>
      <div class="grid">
        <div class="sd-field">
          <label :for="fieldId('view')" class="sd-label">Layout</label>
          <span class="sd-select">
            <select :id="fieldId('view')" class="sd-input" :value="draft.view" :disabled="disabled" :aria-invalid="errors['initial_state.view'] !== undefined" data-testid="setup-view" @change="set({ view: ($event.target as HTMLSelectElement).value as DisplayDraft['view'] })">
              <option v-for="choice in views" :key="choice.value" :value="choice.value">{{ choice.label }}</option>
            </select>
            <AppIcon :icon="ChevronDown" :size="20" />
          </span>
          <p v-if="errors['initial_state.view']" class="sd-error" data-testid="field-error">
            Layout {{ errors['initial_state.view'] }}
          </p>
        </div>

        <div class="sd-field">
          <label :for="fieldId('source')" class="sd-label">Photos from</label>
          <span class="sd-select">
            <select :id="fieldId('source')" class="sd-input" :value="draft.photoSource" :disabled="disabled" :aria-invalid="errors['initial_state.photo_source'] !== undefined" data-testid="setup-source" @change="set({ photoSource: ($event.target as HTMLSelectElement).value as DisplayDraft['photoSource'] })">
              <option v-for="choice in sources" :key="choice.value" :value="choice.value">{{ choice.label }}</option>
            </select>
            <AppIcon :icon="ChevronDown" :size="20" />
          </span>
          <p v-if="errors['initial_state.photo_source']" class="sd-error" data-testid="field-error">
            Photo source {{ errors['initial_state.photo_source'] }}
          </p>
        </div>

        <div class="sd-field">
          <label :for="fieldId('presence')" class="sd-label">Auto presence</label>
          <span class="sd-select">
            <select :id="fieldId('presence')" class="sd-input" :value="draft.autoPresence" :disabled="disabled" :aria-invalid="errors['initial_state.auto_presence'] !== undefined" data-testid="setup-presence" @change="set({ autoPresence: ($event.target as HTMLSelectElement).value as OnOffChoice })">
              <option v-for="choice in ON_OFF" :key="choice.value" :value="choice.value">{{ choice.label }}</option>
            </select>
            <AppIcon :icon="ChevronDown" :size="20" />
          </span>
          <p v-if="errors['initial_state.auto_presence']" class="sd-error" data-testid="field-error">
            Auto presence {{ errors['initial_state.auto_presence'] }}
          </p>
        </div>

        <div class="sd-field">
          <label :for="fieldId('brightness')" class="sd-label">Auto brightness</label>
          <span class="sd-select">
            <select :id="fieldId('brightness')" class="sd-input" :value="draft.autoBrightness" :disabled="disabled" :aria-invalid="errors['initial_state.auto_brightness'] !== undefined" data-testid="setup-brightness" @change="set({ autoBrightness: ($event.target as HTMLSelectElement).value as OnOffChoice })">
              <option v-for="choice in ON_OFF" :key="choice.value" :value="choice.value">{{ choice.label }}</option>
            </select>
            <AppIcon :icon="ChevronDown" :size="20" />
          </span>
          <p v-if="errors['initial_state.auto_brightness']" class="sd-error" data-testid="field-error">
            Auto brightness {{ errors['initial_state.auto_brightness'] }}
          </p>
        </div>
      </div>
    </fieldset>

    <fieldset class="group">
      <legend :id="fieldId('monitor-label')" class="sd-label">
        Monitor
      </legend>
      <p v-if="!status.homeassistant" class="sd-hint" data-testid="setup-monitor-note">
        A monitor needs Home Assistant. Set it up on the Home Assistant tab.
      </p>
      <template v-else>
        <p class="sd-hint">
          A Home Assistant media player the app switches to the wall.
        </p>
        <button
          type="button"
          class="sd-switch"
          role="switch"
          :aria-checked="draft.monitor"
          :aria-labelledby="fieldId('monitor-label')"
          :disabled="disabled"
          data-testid="setup-monitor"
          @click="set({ monitor: !draft.monitor })"
        >
          <span class="track" aria-hidden="true"><span class="knob" /></span>
          <span>{{ draft.monitor ? 'On' : 'Off' }}</span>
        </button>
        <div v-if="draft.monitor" class="grid">
          <div class="sd-field">
            <label :for="fieldId('entity')" class="sd-label">Entity</label>
            <input
              :id="fieldId('entity')"
              class="sd-input id-input"
              autocomplete="off"
              autocapitalize="none"
              spellcheck="false"
              placeholder="media_player.kitchen_monitor"
              :value="draft.entityId"
              :disabled="disabled"
              :aria-invalid="errors['monitor.entity_id'] !== undefined"
              data-testid="setup-entity"
              @input="set({ entityId: ($event.target as HTMLInputElement).value })"
            >
            <p v-if="errors['monitor.entity_id']" class="sd-error" data-testid="field-error">
              Entity {{ errors['monitor.entity_id'] }}
            </p>
          </div>
          <div class="sd-field">
            <label :for="fieldId('wall-source')" class="sd-label">Wall source</label>
            <input
              :id="fieldId('wall-source')"
              class="sd-input"
              autocomplete="off"
              :value="draft.wallSource"
              :disabled="disabled"
              :aria-invalid="errors['monitor.wall_source'] !== undefined"
              data-testid="setup-wall-source"
              @input="set({ wallSource: ($event.target as HTMLInputElement).value })"
            >
            <p v-if="errors['monitor.wall_source']" class="sd-error" data-testid="field-error">
              Wall source {{ errors['monitor.wall_source'] }}
            </p>
            <p v-else class="sd-hint">
              The input that is the Pi, as the entity names it.
            </p>
          </div>
          <div class="sd-field">
            <span :id="fieldId('power-label')" class="sd-label">Power</span>
            <button type="button" class="sd-switch" role="switch" :aria-checked="draft.power" :aria-labelledby="fieldId('power-label')" :disabled="disabled" data-testid="setup-power" @click="set({ power: !draft.power })">
              <span class="track" aria-hidden="true"><span class="knob" /></span>
              <span>{{ draft.power ? 'On' : 'Off' }}</span>
            </button>
            <p class="sd-hint">
              Turn the monitor on and off with the wall's screen.
            </p>
          </div>
          <div class="sd-field">
            <span :id="fieldId('track-label')" class="sd-label">Track input</span>
            <button type="button" class="sd-switch" role="switch" :aria-checked="draft.trackInput" :aria-labelledby="fieldId('track-label')" :disabled="disabled" data-testid="setup-track" @click="set({ trackInput: !draft.trackInput })">
              <span class="track" aria-hidden="true"><span class="knob" /></span>
              <span>{{ draft.trackInput ? 'On' : 'Off' }}</span>
            </button>
            <p class="sd-hint">
              Read which input it is on, to know when it shows something else.
            </p>
          </div>
        </div>
        <p v-if="errors.monitor" class="sd-error" data-testid="field-error">
          Monitor {{ errors.monitor }}
        </p>
      </template>
    </fieldset>
  </div>
</template>

<style scoped>
.setup-fields {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px 20px;
}

.group {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.group > .grid {
  align-self: stretch;
}

.group legend {
  padding: 0;
  margin-bottom: 4px;
}

.sd-switch {
  align-self: flex-start;
}

.id-input {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

@media (max-width: 760px) {
  .grid {
    grid-template-columns: 1fr;
  }
}
</style>
