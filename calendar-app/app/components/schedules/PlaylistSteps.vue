<script setup lang="ts">
import { ArrowDown, ArrowUp, ChevronDown, Plus, X } from 'lucide-vue-next'
import { VIEWS } from '../../../shared/display'
import type { CustomLayout } from '../../../shared/layouts'
import { MAX_STEPS } from '../../../shared/schedules'
import type { ScheduleStep, StepView } from '../../../shared/schedules'
import type { SpecialDayScene } from '../../../shared/special-days'
import type { PhotoFeedChoice } from '../../../shared/settings'
import { photoFeedOptions } from '~/utils/layoutEditor'
import { durationParts, moveScheduleItem, newScheduleStep, stepTakesPhotoFeed, stepWithDuration, stepWithView } from '~/utils/scheduleEditor'
import { viewLabel } from '~/utils/settings'

// A playlist's steps, for an entry of the week or of a date override (PR P.9
// moved it out of ScheduleEditor.vue so both use it): each step's view, its
// layout or photo feed where it takes one, and how long it stays up, moved
// with buttons. The parent owns the list and the checks.

const props = withDefaults(defineProps<{
  steps: readonly ScheduleStep[]
  /** Names the entry in the labels: `entry 2`, `Christmas Day entry 1`. */
  owner: string
  /** Where the parent's checks put this playlist's messages: `entries.2`, `overrides.0.entries.1`. */
  path: string
  /** The parent's messages at a path. */
  errorsAt: (path: string) => string[]
  layouts?: readonly Pick<CustomLayout, 'id' | 'name'>[]
  photoFeeds?: readonly PhotoFeedChoice[] | null
  /** The special day scenes, for a scene step (PR P.10). Null until they have been read. */
  scenes?: readonly Pick<SpecialDayScene, 'id' | 'name'>[] | null
}>(), { layouts: () => [], photoFeeds: null, scenes: null })

const emit = defineEmits<{
  'update:steps': [steps: ScheduleStep[]]
}>()

const setSteps = (steps: ScheduleStep[]) => emit('update:steps', steps)
const updateStep = (stepIndex: number, step: ScheduleStep) => setSteps(props.steps.map((candidate, at) => at === stepIndex ? step : candidate))
const addStep = () => {
  if (props.steps.length < MAX_STEPS) setSteps([...props.steps, newScheduleStep()])
}
const removeStep = (stepIndex: number) => setSteps(props.steps.filter((_, at) => at !== stepIndex))
const moveStep = (stepIndex: number, delta: -1 | 1) => setSteps(moveScheduleItem(props.steps, stepIndex, delta))

const pickView = (stepIndex: number, view: string) => updateStep(stepIndex, stepWithView(props.steps[stepIndex]!, view as StepView, props.layouts, props.scenes ?? []))

function pickScene(stepIndex: number, scene: string) {
  updateStep(stepIndex, { ...props.steps[stepIndex]!, scene })
}

function pickLayout(stepIndex: number, layout: string) {
  updateStep(stepIndex, { ...props.steps[stepIndex]!, layout })
}

/** A step's photo feed is picked by its place in the list, because null (the default) is not a value an option can hold. */
function feedOptionsFor(step: ScheduleStep) {
  return photoFeedOptions(props.photoFeeds ?? [], step.photo_feed)
}
function feedIndexOf(step: ScheduleStep): number {
  return Math.max(0, feedOptionsFor(step).findIndex(option => option.value === (step.photo_feed ?? null)))
}
function pickFeed(stepIndex: number, choice: string) {
  const step = props.steps[stepIndex]!
  const value = feedOptionsFor(step)[Number(choice)]?.value ?? null
  const { photo_feed: _feed, ...rest } = step
  updateStep(stepIndex, value === null ? rest : { ...rest, photo_feed: value })
}

function setDuration(stepIndex: number, part: 'minutes' | 'seconds', value: string) {
  const step = props.steps[stepIndex]!
  const parts = durationParts(step.seconds)
  const number = value === '' ? 0 : Number(value)
  updateStep(stepIndex, stepWithDuration(step, part === 'minutes' ? number : parts.minutes, part === 'seconds' ? number : parts.seconds))
}

/** The views a step can show. Custom is offered only when there is a layout, and a scene only when there is a scene, unless the step already shows one. */
function viewsFor(step: ScheduleStep): readonly StepView[] {
  const views: StepView[] = VIEWS.filter(view => view !== 'custom' || props.layouts.length > 0 || step.view === 'custom')
  if ((props.scenes?.length ?? 0) > 0 || step.view === 'scene') views.push('scene')
  return views
}

const stepViewLabel = (view: StepView) => view === 'scene' ? 'Special day scene' : viewLabel(view)

/** Whether a scene step's scene is not among the scenes (once they are known), or not picked yet. */
const sceneMissing = (step: ScheduleStep) => !step.scene || (props.scenes !== null && !props.scenes.some(scene => scene.id === step.scene))
</script>

<template>
  <ol class="steps" :aria-label="`Steps of ${owner}`">
    <li v-for="(step, stepIndex) in steps" :key="stepIndex" class="step" :data-step="stepIndex" data-testid="schedule-step">
      <span class="step-number" aria-hidden="true">{{ stepIndex + 1 }}</span>
      <div class="step-fields">
        <label class="step-field view">
          <span class="group-label">View</span>
          <span class="sd-select">
            <select :value="step.view" class="sd-input" :aria-label="`View of step ${stepIndex + 1}`" data-testid="step-view" @change="pickView(stepIndex, ($event.target as HTMLSelectElement).value)">
              <option v-for="view in viewsFor(step)" :key="view" :value="view">{{ stepViewLabel(view) }}</option>
            </select>
            <AppIcon :icon="ChevronDown" :size="20" />
          </span>
        </label>
        <label v-if="step.view === 'custom'" class="step-field">
          <span class="group-label">Layout</span>
          <span class="sd-select">
            <select :value="step.layout ?? ''" class="sd-input" :aria-label="`Layout of step ${stepIndex + 1}`" data-testid="step-layout" @change="pickLayout(stepIndex, ($event.target as HTMLSelectElement).value)">
              <option v-if="!step.layout || !layouts.some(layout => layout.id === step.layout)" value="" disabled>{{ step.layout ? `${step.layout} (deleted)` : 'Pick a layout' }}</option>
              <option v-for="layout in layouts" :key="layout.id" :value="layout.id">{{ layout.name }}</option>
            </select>
            <AppIcon :icon="ChevronDown" :size="20" />
          </span>
        </label>
        <label v-if="step.view === 'scene'" class="step-field">
          <span class="group-label">Scene</span>
          <span class="sd-select">
            <select :value="step.scene ?? ''" class="sd-input" :aria-label="`Scene of step ${stepIndex + 1}`" data-testid="step-scene" @change="pickScene(stepIndex, ($event.target as HTMLSelectElement).value)">
              <option v-if="sceneMissing(step)" :value="step.scene ?? ''" disabled>{{ step.scene ? (scenes === null ? step.scene : `${step.scene} (deleted)`) : 'Pick a scene' }}</option>
              <option v-for="scene in scenes ?? []" :key="scene.id" :value="scene.id">{{ scene.name }}</option>
            </select>
            <AppIcon :icon="ChevronDown" :size="20" />
          </span>
        </label>
        <label v-if="photoFeeds && stepTakesPhotoFeed(step.view)" class="step-field">
          <span class="group-label">Photos from</span>
          <span class="sd-select">
            <select :value="feedIndexOf(step)" class="sd-input" :aria-label="`Photos from, step ${stepIndex + 1}`" data-testid="step-feed" @change="pickFeed(stepIndex, ($event.target as HTMLSelectElement).value)">
              <option v-for="(option, optionIndex) in feedOptionsFor(step)" :key="option.value ?? ''" :value="optionIndex">{{ option.label }}</option>
            </select>
            <AppIcon :icon="ChevronDown" :size="20" />
          </span>
        </label>
        <div class="step-field duration" role="group" :aria-label="`How long step ${stepIndex + 1} stays up`">
          <span class="group-label">For</span>
          <input :value="durationParts(step.seconds).minutes" class="sd-input number" type="number" min="0" max="1440" inputmode="numeric" :aria-label="`Minutes, step ${stepIndex + 1}`" data-testid="step-minutes" @change="setDuration(stepIndex, 'minutes', ($event.target as HTMLInputElement).value)">
          <span class="unit">min</span>
          <input :value="durationParts(step.seconds).seconds" class="sd-input number" type="number" min="0" max="59" inputmode="numeric" :aria-label="`Seconds, step ${stepIndex + 1}`" data-testid="step-seconds" @change="setDuration(stepIndex, 'seconds', ($event.target as HTMLInputElement).value)">
          <span class="unit">s</span>
        </div>
      </div>
      <div class="step-buttons">
        <button type="button" class="icon" :aria-label="`Move step ${stepIndex + 1} up`" title="Move up" :disabled="stepIndex === 0" data-testid="step-up" @click="moveStep(stepIndex, -1)">
          <AppIcon :icon="ArrowUp" :size="20" />
        </button>
        <button type="button" class="icon" :aria-label="`Move step ${stepIndex + 1} down`" title="Move down" :disabled="stepIndex === steps.length - 1" data-testid="step-down" @click="moveStep(stepIndex, 1)">
          <AppIcon :icon="ArrowDown" :size="20" />
        </button>
        <button type="button" class="icon" :aria-label="`Remove step ${stepIndex + 1}`" title="Remove step" :disabled="steps.length === 1" data-testid="step-remove" @click="removeStep(stepIndex)">
          <AppIcon :icon="X" :size="20" />
        </button>
      </div>
      <p v-for="message in errorsAt(`${path}.steps.${stepIndex}`)" :key="message" class="sd-error step-error" data-testid="step-error">
        {{ message }}
      </p>
    </li>
  </ol>
  <p v-for="message in errorsAt(`${path}.steps`)" :key="message" class="sd-error" data-testid="steps-error">
    {{ message }}
  </p>
  <div class="step-actions">
    <SettingsPillButton class="compact" :disabled="steps.length >= MAX_STEPS" data-testid="add-step" @click="addStep()">
      <AppIcon :icon="Plus" :size="20" />
      Add a step
    </SettingsPillButton>
    <p class="sd-hint">
      The steps play in order and round again, from the moment the window opens.
    </p>
  </div>
</template>

<style scoped>
.steps {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.step {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px 12px;
  padding: 12px;
  border: 2px solid var(--line);
  border-radius: 20px;
}

.step-number {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: var(--bg);
  font-size: 14px;
  font-weight: 800;
}

.step-fields {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 16px;
  min-width: 0;
}

.step-field {
  display: flex;
  flex: 1 1 220px;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.step-field .sd-select {
  flex: 1;
  min-width: 0;
}

.step-field.duration {
  flex: 0 1 auto;
}

.number {
  width: 5.2em;
  padding: 0 10px;
  text-align: right;
}

.unit {
  color: var(--muted);
  font-size: 14px;
  font-weight: 700;
}

.group-label {
  color: var(--muted);
  font-size: 14px;
  font-weight: 700;
  white-space: nowrap;
}

.step-buttons {
  display: flex;
  gap: 6px;
}

.step-error {
  grid-column: 2 / -1;
}

.step-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 16px;
}

.step-actions .sd-hint {
  flex: 1 1 240px;
}

.icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 2px solid var(--line);
  border-radius: 50%;
  background: var(--bg);
  color: var(--text);
  cursor: pointer;
  touch-action: manipulation;
}

.icon:disabled {
  opacity: 0.4;
  cursor: default;
}

.icon:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 3px;
}

.compact {
  padding: 0 14px;
  gap: 6px;
}

@media (max-width: 560px) {
  .step {
    grid-template-columns: auto minmax(0, 1fr);
  }

  .step-buttons {
    grid-column: 2;
  }

  /* The minutes and seconds fit beside each other on a phone: narrower boxes, and the group's label is left to its aria-label and the units. */
  .number {
    width: 3.6em;
  }

  .step-field.duration > .group-label {
    display: none;
  }
}
</style>
