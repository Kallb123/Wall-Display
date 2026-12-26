<script setup lang="ts">
import { ChevronDown } from 'lucide-vue-next'
import { ANIMATION_LABELS, FULL_SCREEN_ANIMATIONS } from '../../../shared/animations'
import type { FullScreenAnimation } from '../../../shared/animations'
import { WALL_FONTS } from '../../../shared/fonts'
import { MOTIONS, NIGHT_TEXTS, ORIENTATIONS, TAKEOVER_ART_PLACES } from '../../../shared/display'
import { STYLE_LABELS, STYLED_COMPONENT_LABELS, STYLED_COMPONENTS, STYLES } from '../../../shared/styles'
import type { Style, StyledComponent } from '../../../shared/styles'
import { hasWind, WEATHER_LABELS, WIND_UNITS } from '../../../shared/weather'
import type { WeatherCondition, WeatherSnapshot, WindUnit } from '../../../shared/weather'
import type { DisplayPreferences, DisplayPreferencesEntry, PreferencesUpdate } from '../../../shared/settings'
import type { DisplayPreferencePart } from '~/utils/preferences'
import {
  DISPLAY_PART_KEYS,
  MOTION_LABELS,
  NIGHT_TEXT_LABELS,
  ORIENTATION_LABELS,
  TAKEOVER_ART_LABELS,
  THEME_LABELS,
  WEATHER_ANIMATION_CONDITIONS,
  WEATHER_ON_DATES_KEYS,
  WEATHER_ON_DATES_LABELS,
  WEEK_START_LABELS,
  draftOf,
  editedKeys,
  hourLabel,
  lookSummary,
  numberOrNull,
  refreshedDraft,
  saveUpdate,
  timingSummary,
} from '~/utils/preferences'
import { wallFontFamily } from '~/utils/layoutFonts'
import '~/assets/special-days-form.css'

// One part of a display's preferences (PR 5.6), as a section of its card that
// starts closed (issue 236): Look (theme, style, orientation, the hours and
// what is drawn), or Schedule and timing. Each part edits a draft of its own
// and has its own Save, which sends only the keys that were edited, and the
// server saves them into the config. The page does the sending, tells the form
// what the server refused in `errors`, and puts the outcome in the slot.
const props = defineProps<{
  entry: DisplayPreferencesEntry
  part: DisplayPreferencePart
  /** The config has an `alarm` block, so the night view can show the next alarm. */
  alarmConfigured: boolean
  saving: boolean
  /** A message per refused key, from a 400. */
  errors: Record<string, string>
  /** The schedule library, for the Schedule choice. Null or left out while it is not known. */
  schedules?: readonly { id: string, name: string }[] | null
  /** The weather now, for the unit of the wind and whether the forecast has any. Null or left out when there is none or it is not known. */
  weather?: WeatherSnapshot | null
}>()

const emit = defineEmits<{
  submit: [update: PreferencesUpdate<DisplayPreferences>]
}>()

/** The part's settings: the form, the code and a save are about these alone. */
const KEYS = DISPLAY_PART_KEYS[props.part]
const title = props.part === 'look' ? 'Look' : 'Schedule and timing'

const draft = ref<DisplayPreferences>(draftOf(props.entry.values))
/** The keys of the last thing sent, so the draft knows which to take from the answer. */
let sent: string[] = []

watch(() => props.entry, (next, before) => {
  draft.value = refreshedDraft(draft.value, before.values, next.values, KEYS, sent)
  sent = []
})

const edited = computed(() => editedKeys(draft.value, props.entry.values, KEYS))
const dirty = computed(() => edited.value.length > 0)

// The code (issue 202): every key as YAML or JSON. Once what is typed passes, it is the draft; the server checks the values when it is saved.
const { mode } = useEditorMode()
const codeInvalid = ref(false)
const codeValue = computed(() => Object.fromEntries(KEYS.map(key => [key, draft.value[key]])))
const codeSchema = preferenceKeysSchema(KEYS)
/** What the server refused at the last save, by key, for the code to show. */
const codeProblems = computed(() => Object.entries(props.errors).filter(([key]) => key !== '_').map(([key, message]) => `${key}: ${message}`))

function save() {
  if (mode.value === 'code' && codeInvalid.value) return
  const update = saveUpdate(draft.value, props.entry.values, KEYS)
  if (!update) return
  sent = Object.keys(update.set)
  emit('submit', update)
}

function discard() {
  draft.value = draftOf(props.entry.values)
}

/** What the closed section says: the values in force, not the draft. */
const summary = computed(() => {
  const { values } = props.entry
  if (props.part === 'look') return lookSummary(values)
  return timingSummary(values, props.schedules?.find(schedule => schedule.id === values.schedule)?.name)
})

const id = (key: string) => `${props.entry.id}-${key}`
const invalid = (key: string) => Boolean(props.errors[key])
const describedby = (key: string, hint = false) => [hint ? `pref-${props.entry.id}-${key}-hint` : null, props.errors[key] ? `pref-${props.entry.id}-${key}-error` : null].filter(Boolean).join(' ') || undefined

const FROM_HOURS = Array.from({ length: 24 }, (_, hour) => hour)
const TO_HOURS = Array.from({ length: 24 }, (_, hour) => hour + 1)
const AFTERNOON_HOURS = Array.from({ length: 22 }, (_, hour) => hour + 1)
const EVENING_HOURS = Array.from({ length: 22 }, (_, hour) => hour + 2)

/** Gives one view a style of its own, or (empty) lets it follow the display again. */
function setViewStyle(component: StyledComponent, value: string) {
  const { [component]: _before, ...others } = draft.value.styles
  draft.value.styles = value === '' ? others : { ...others, [component]: value as Style }
}

/** Plays an animation while the weather is `condition`, or (empty) none. */
function setWeatherAnimation(condition: WeatherCondition, value: string) {
  const { [condition]: _before, ...others } = draft.value.weather_animations
  draft.value.weather_animations = value === '' ? others : { ...others, [condition]: value as FullScreenAnimation }
}

/** The Schedule choice's options: None, the library by name, and the one chosen now if it has left the library. */
const scheduleOptions = computed(() => {
  const list = props.schedules ?? []
  const current = draft.value.schedule
  const options = [{ value: '', label: 'None' }, ...list.map(schedule => ({ value: schedule.id, label: schedule.name }))]
  if (current && !list.some(schedule => schedule.id === current)) options.push({ value: current, label: props.schedules ? `${current} (deleted)` : current })
  return options
})

function setSchedule(value: string) {
  draft.value.schedule = value === '' ? null : value
}

const windUnitLabel = computed(() => props.weather?.wind_speed_unit ? `As Home Assistant (${props.weather.wind_speed_unit})` : 'As Home Assistant')
const windHint = computed(() => {
  if (props.weather && !hasWind(props.weather)) return 'Your weather in Home Assistant gives no wind speed in its forecast, so none can be shown.'
  return 'Adds the wind speed to a day\'s forecast when it is above this, in the unit chosen here. Leave the number empty to never show it.'
})

function setWindAbove(event: Event) {
  // A blank box is null: no wind.
  draft.value.wind_above = numberOrNull((event.target as HTMLInputElement).value)
}

function setWindUnit(value: string) {
  draft.value.wind_unit = value === '' ? null : value as WindUnit
}

function setResumeMinutes(event: Event) {
  // A blank box is null, which the server turns away with a message of its own.
  draft.value.resume_after_minutes = numberOrNull((event.target as HTMLInputElement).value) as number
}

function setMinutes(event: Event) {
  // A blank box is null, which the server turns away with a message of its own.
  draft.value.month_return_minutes = numberOrNull((event.target as HTMLInputElement).value) as number
}
</script>

<template>
  <SettingsFold :title="title" :name="part" :summary="summary" :unsaved="dirty" :data-testid="`display-${part}`">
    <form class="prefs" :data-preferences="entry.id" novalidate @submit.prevent="save">
      <p v-if="errors._" class="sd-error" role="alert" data-testid="field-error-form">
        {{ errors._ }}
      </p>

      <div class="mode">
        <SettingsModeSwitch v-model="mode" />
      </div>

      <template v-if="mode === 'code'">
        <SettingsCodeView
          kind="display_preferences"
          label="The display's preferences"
          :value="codeValue"
          :keys="KEYS"
          :schema="codeSchema"
          :checks="codeProblems"
          @update="draft = { ...draft, ...($event as Partial<DisplayPreferences>) }"
          @invalid="codeInvalid = $event"
        />
        <p class="sd-hint">
          A key left out stays as it is. Save sends only the keys that changed, and the server checks each value as it does for the form.
        </p>
      </template>
      <template v-else>
        <div v-if="part === 'look'" class="grid">
          <SettingsPreferenceField :scope="entry.id" name="theme" label="Theme" :error="errors.theme">
            <div class="sd-pills" role="radiogroup" aria-label="Theme">
              <label v-for="(label, value) in THEME_LABELS" :key="value" class="sd-pill">
                <input v-model="draft.theme" type="radio" :name="id('theme')" :value="value" :data-testid="`theme-${value}`">
                <span class="face">{{ label }}</span>
              </label>
            </div>
          </SettingsPreferenceField>

          <SettingsPreferenceField
            :scope="entry.id"
            name="style"
            label="Style"
         
         
            hint="Soft is rounded tiles and initials. Classic is ruled rows and coloured dots."
            :error="errors.style"
         
          >
            <div class="sd-pills" role="radiogroup" aria-label="Style">
              <label v-for="value in STYLES" :key="value" class="sd-pill">
                <input v-model="draft.style" type="radio" :name="id('style')" :value="value" :data-testid="`style-${value}`">
                <span class="face">{{ STYLE_LABELS[value] }}</span>
              </label>
            </div>
          </SettingsPreferenceField>

          <SettingsPreferenceField
            class="per-view"
            :scope="entry.id"
            name="highlight_font"
            label="Highlight font"
            :label-id="id('highlight-font-label')"
            hint="For titles, clocks, greetings and the values on tiles. A layout can still choose its own for its clock and day numbers."
            :error="errors.highlight_font"
          >
            <SettingsFontChoices
              v-slot="{ font }"
              :choices="WALL_FONTS"
              :value="draft.highlight_font"
              :labelledby="id('highlight-font-label')"
              :describedby="describedby('highlight_font', true)"
              testid="highlight_font"
              @pick="draft.highlight_font = $event"
            >
              <span class="font-sample" :style="{ fontFamily: wallFontFamily(font) }" aria-hidden="true">Today 21°</span>
            </SettingsFontChoices>
          </SettingsPreferenceField>

          <SettingsPreferenceField
            class="per-view"
            :scope="entry.id"
            name="styles"
            label="Per calendar"
            label-id="styles-label"
         
         
            hint="Each kind of calendar can have a style of its own. Those left as the display follow Style."
            :error="errors.styles"
         
          >
            <div class="views" role="group" aria-labelledby="styles-label" :aria-describedby="describedby('styles', true)">
              <label v-for="component in STYLED_COMPONENTS" :key="component" class="view-style">
                <span class="view-name">{{ STYLED_COMPONENT_LABELS[component] }}</span>
                <span class="sd-select">
                  <select :value="draft.styles[component] ?? ''" class="sd-input" :aria-invalid="invalid('styles')" :data-testid="`styles-${component}`" @change="setViewStyle(component, ($event.target as HTMLSelectElement).value)">
                    <option value="">Same as display</option>
                    <option v-for="value in STYLES" :key="value" :value="value">{{ STYLE_LABELS[value] }}</option>
                  </select>
                  <AppIcon :icon="ChevronDown" :size="20" />
                </span>
              </label>
            </div>
          </SettingsPreferenceField>

          <SettingsPreferenceField
            :scope="entry.id"
            name="orientation"
            label="Orientation"
         
         
            hint="Auto is portrait when the screen is taller than it is wide. A link can set it for one device."
            :error="errors.orientation"
         
          >
            <div class="sd-pills" role="radiogroup" aria-label="Orientation">
              <label v-for="value in ORIENTATIONS" :key="value" class="sd-pill">
                <input v-model="draft.orientation" type="radio" :name="id('orientation')" :value="value" :data-testid="`orientation-${value}`">
                <span class="face">{{ ORIENTATION_LABELS[value] }}</span>
              </label>
            </div>
          </SettingsPreferenceField>

          <SettingsPreferenceField :scope="entry.id" name="week_start" label="Week starts on" :error="errors.week_start">
            <div class="sd-pills" role="radiogroup" aria-label="Week starts on">
              <label v-for="(label, value) in WEEK_START_LABELS" :key="value" class="sd-pill">
                <input v-model="draft.week_start" type="radio" :name="id('week_start')" :value="value" :data-testid="`week_start-${value}`">
                <span class="face">{{ label }}</span>
              </label>
            </div>
          </SettingsPreferenceField>

          <SettingsPreferenceField
            :scope="entry.id"
            name="week_hours"
            label="Week hours"
            label-id="week-hours-label"
         
         
            hint="The hours the week draws in full; the rest is folded away."
            :error="errors.week_hours"
         
          >
            <div class="pair" role="group" aria-labelledby="week-hours-label">
              <span class="sd-select">
                <select v-model.number="draft.week_hours.from" class="sd-input" aria-label="From" :aria-invalid="invalid('week_hours')" data-testid="week_hours-from">
                  <option v-for="hour in FROM_HOURS" :key="hour" :value="hour">{{ hourLabel(hour) }}</option>
                </select>
                <AppIcon :icon="ChevronDown" :size="20" />
              </span>
              <span class="to" aria-hidden="true">to</span>
              <span class="sd-select">
                <select v-model.number="draft.week_hours.to" class="sd-input" aria-label="To" :aria-invalid="invalid('week_hours')" data-testid="week_hours-to">
                  <option v-for="hour in TO_HOURS" :key="hour" :value="hour">{{ hourLabel(hour) }}</option>
                </select>
                <AppIcon :icon="ChevronDown" :size="20" />
              </span>
            </div>
          </SettingsPreferenceField>

          <SettingsPreferenceField
            :scope="entry.id"
            name="day_parts"
            label="Parts of the day"
            label-id="day-parts-label"
         
         
            hint="Where Day parts splits a day into morning, afternoon and evening."
            :error="errors.day_parts"
         
          >
            <div class="pair" role="group" aria-labelledby="day-parts-label">
              <span class="to" aria-hidden="true">Afternoon from</span>
              <span class="sd-select">
                <select v-model.number="draft.day_parts.afternoon" class="sd-input" aria-label="Afternoon from" :aria-invalid="invalid('day_parts')" data-testid="day_parts-afternoon">
                  <option v-for="hour in AFTERNOON_HOURS" :key="hour" :value="hour">{{ hourLabel(hour) }}</option>
                </select>
                <AppIcon :icon="ChevronDown" :size="20" />
              </span>
              <span class="to" aria-hidden="true">Evening from</span>
              <span class="sd-select">
                <select v-model.number="draft.day_parts.evening" class="sd-input" aria-label="Evening from" :aria-invalid="invalid('day_parts')" data-testid="day_parts-evening">
                  <option v-for="hour in EVENING_HOURS" :key="hour" :value="hour">{{ hourLabel(hour) }}</option>
                </select>
                <AppIcon :icon="ChevronDown" :size="20" />
              </span>
            </div>
          </SettingsPreferenceField>

          <SettingsPreferenceField
            :scope="entry.id"
            name="weather_on_dates"
            label="Weather on dates"
            label-id="weather-on-dates-label"
         
         
            hint="Shows each day's forecast next to its date."
            :error="errors.weather_on_dates"
         
          >
            <div class="sd-pills" role="group" aria-labelledby="weather-on-dates-label" :aria-describedby="describedby('weather_on_dates', true)">
              <label v-for="key in WEATHER_ON_DATES_KEYS" :key="key" class="sd-pill">
                <input v-model="draft.weather_on_dates[key]" type="checkbox" :data-testid="`weather_on_dates-${key}`">
                <span class="face">{{ WEATHER_ON_DATES_LABELS[key] }}</span>
              </label>
            </div>
          </SettingsPreferenceField>

          <SettingsPreferenceField
            :scope="entry.id"
            name="wind_above"
            label="Show wind above"
            :label-for="id('wind_above')"
            :hint="windHint"
            :error="errors.wind_above ?? errors.wind_unit"
          >
            <div class="pair">
              <input
                :id="id('wind_above')"
                class="sd-input wind-above"
                type="number"
                inputmode="numeric"
                min="0"
                max="200"
                placeholder="Never"
                :value="draft.wind_above ?? ''"
                :aria-invalid="invalid('wind_above')"
                :aria-describedby="describedby('wind_above', true)"
                data-testid="wind_above"
                @input="setWindAbove"
              >
              <span class="sd-select">
                <select :value="draft.wind_unit ?? ''" class="sd-input" aria-label="Wind speed unit" :aria-invalid="invalid('wind_unit')" data-testid="wind_unit" @change="setWindUnit(($event.target as HTMLSelectElement).value)">
                  <option value="">{{ windUnitLabel }}</option>
                  <option v-for="unit in WIND_UNITS" :key="unit" :value="unit">{{ unit === 'kn' ? 'knots' : unit }}</option>
                </select>
                <AppIcon :icon="ChevronDown" :size="20" />
              </span>
            </div>
          </SettingsPreferenceField>

          <SettingsPreferenceField
            class="per-view"
            :scope="entry.id"
            name="weather_animations"
            label="Weather animations"
            label-id="weather-animations-label"
            hint="Plays an animation over the whole wall while the weather outside is like this. Needs the weather from Home Assistant. Stops when the screen is off or dimmed, on the Night layout, and when the device asks for reduced motion. A special day's own animation plays instead while it takes over."
            :error="errors.weather_animations"
          >
            <div class="views" role="group" aria-labelledby="weather-animations-label" :aria-describedby="describedby('weather_animations', true)">
              <label v-for="condition in WEATHER_ANIMATION_CONDITIONS" :key="condition" class="view-style">
                <span class="view-name">{{ WEATHER_LABELS[condition] }}</span>
                <span class="sd-select">
                  <select :value="draft.weather_animations[condition] ?? ''" class="sd-input" :aria-invalid="invalid('weather_animations')" :data-testid="`weather_animations-${condition}`" @change="setWeatherAnimation(condition, ($event.target as HTMLSelectElement).value)">
                    <option value="">None</option>
                    <option v-for="value in FULL_SCREEN_ANIMATIONS" :key="value" :value="value">{{ ANIMATION_LABELS[value] }}</option>
                  </select>
                  <AppIcon :icon="ChevronDown" :size="20" />
                </span>
              </label>
            </div>
          </SettingsPreferenceField>

          <SettingsPreferenceField
            :scope="entry.id"
            name="show_locations"
            label="Event locations"
            label-id="show-locations-label"
         
         
            hint="Shows an event's location under its title where there is room."
            :error="errors.show_locations"
         
          >
            <button
              type="button"
              class="sd-switch"
              role="switch"
              :aria-checked="draft.show_locations"
              aria-labelledby="show-locations-label"
              data-testid="show_locations"
              @click="draft.show_locations = !draft.show_locations"
            >
              <span class="track" aria-hidden="true"><span class="knob" /></span>
              <span>{{ draft.show_locations ? 'On' : 'Off' }}</span>
            </button>
          </SettingsPreferenceField>

          <SettingsPreferenceField
            :scope="entry.id"
            name="burn_in"
            label="Burn-in shifting"
            label-id="burn-in-label"
         
         
            hint="Moves the wall's content a little all day, so a still picture doesn't mark the screen."
            :error="errors.burn_in"
         
          >
            <button
              type="button"
              class="sd-switch"
              role="switch"
              :aria-checked="draft.burn_in"
              aria-labelledby="burn-in-label"
              data-testid="burn_in"
              @click="draft.burn_in = !draft.burn_in"
            >
              <span class="track" aria-hidden="true"><span class="knob" /></span>
              <span>{{ draft.burn_in ? 'On' : 'Off' }}</span>
            </button>
          </SettingsPreferenceField>

          <SettingsPreferenceField
            :scope="entry.id"
            name="motion"
            label="Motion"
         
         
            hint="Slow, subtle movement: the photo frame pans and zooms very slightly. Stops when the screen is off or dimmed, on the Night layout, and when the device asks for reduced motion."
            :error="errors.motion"
         
          >
            <div class="sd-pills" role="radiogroup" aria-label="Motion">
              <label v-for="value in MOTIONS" :key="value" class="sd-pill">
                <input v-model="draft.motion" type="radio" :name="id('motion')" :value="value" :data-testid="`motion-${value}`">
                <span class="face">{{ MOTION_LABELS[value] }}</span>
              </label>
            </div>
          </SettingsPreferenceField>

          <SettingsPreferenceField
            :scope="entry.id"
            name="takeover_art"
            label="Takeover art"
         
         
            hint="Where a special day's full-screen art is drawn. Behind the calendar it shows in the margins and gaps, which on a portrait wall is very little. Over it, the whole picture shows and the calendar shows through its clear parts, so it suits art with a clear background (such as the Birthday starter); art that fills the picture, such as a sky, would hide the calendar."
            :error="errors.takeover_art"
         
          >
            <div class="sd-pills" role="radiogroup" aria-label="Takeover art">
              <label v-for="value in TAKEOVER_ART_PLACES" :key="value" class="sd-pill">
                <input v-model="draft.takeover_art" type="radio" :name="id('takeover_art')" :value="value" :data-testid="`takeover_art-${value}`">
                <span class="face">{{ TAKEOVER_ART_LABELS[value] }}</span>
              </label>
            </div>
          </SettingsPreferenceField>

          <SettingsPreferenceField
            :scope="entry.id"
            name="night_text"
            label="Night text"
         
         
            :hint="alarmConfigured ? 'Shown under the clock at night.' : 'Shown under the clock at night. Next alarm needs an alarm block in the config.'"
            :error="errors.night_text"
         
          >
            <div class="sd-pills" role="radiogroup" aria-label="Night text">
              <label v-for="value in NIGHT_TEXTS" :key="value" class="sd-pill">
                <input v-model="draft.night_text" type="radio" :name="id('night_text')" :value="value" :disabled="value === 'next_alarm' && !alarmConfigured" :data-testid="`night_text-${value}`">
                <span class="face">{{ NIGHT_TEXT_LABELS[value] }}</span>
              </label>
            </div>
          </SettingsPreferenceField>
        </div>
        <div v-else class="grid">
          <SettingsPreferenceField
            :scope="entry.id"
            name="schedule"
            label="Schedule"
            :label-for="id('schedule')"
         
         
            hint="The schedule this display runs, from the Schedules tab. None leaves the wall as it is."
            :error="errors.schedule"
         
          >
            <span class="sd-select">
              <select
                :id="id('schedule')"
                :value="draft.schedule ?? ''"
                class="sd-input"
                :aria-invalid="invalid('schedule')"
                :aria-describedby="describedby('schedule', true)"
                data-testid="schedule"
                @change="setSchedule(($event.target as HTMLSelectElement).value)"
              >
                <option v-for="option in scheduleOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
              </select>
              <AppIcon :icon="ChevronDown" :size="20" />
            </span>
          </SettingsPreferenceField>

          <SettingsPreferenceField
            :scope="entry.id"
            name="resume_after_minutes"
            label="Schedule resumes after"
            :label-for="id('resume_after_minutes')"
         
         
            hint="Minutes a layout chosen by hand stays before the schedule picks up again. It never holds past the end of the entry."
            :error="errors.resume_after_minutes"
         
          >
            <input
              :id="id('resume_after_minutes')"
              class="sd-input"
              type="number"
              inputmode="numeric"
              min="1"
              max="1440"
              :value="draft.resume_after_minutes ?? ''"
              :aria-invalid="invalid('resume_after_minutes')"
              :aria-describedby="describedby('resume_after_minutes', true)"
              data-testid="resume_after_minutes"
              @input="setResumeMinutes"
            >
          </SettingsPreferenceField>

          <SettingsPreferenceField
            :scope="entry.id"
            name="month_return_minutes"
            label="Month returns after"
            :label-for="id('month_return_minutes')"
         
         
            hint="Minutes before a month someone paged to goes back to the current one."
            :error="errors.month_return_minutes"
         
          >
            <input
              :id="id('month_return_minutes')"
              class="sd-input"
              type="number"
              inputmode="numeric"
              min="1"
              max="1440"
              :value="draft.month_return_minutes ?? ''"
              :aria-invalid="invalid('month_return_minutes')"
              :aria-describedby="describedby('month_return_minutes', true)"
              data-testid="month_return_minutes"
              @input="setMinutes"
            >
          </SettingsPreferenceField>
        </div>
      </template>

      <SettingsPreferenceActions :dirty="dirty" :saving="saving" @save="save" @discard="discard" />
      <slot />
    </form>
  </SettingsFold>
</template>

<style scoped>
.prefs {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.mode {
  display: flex;
  justify-content: flex-end;
  margin-bottom: -8px;
}

.grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px 32px;
}

.font-sample {
  font-size: 20px;
  line-height: 32px;
  white-space: nowrap;
}

.per-view {
  grid-column: 1 / -1;
}

.views {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(380px, 1fr));
  gap: 12px 20px;
}

.view-style {
  display: flex;
  align-items: center;
  gap: 10px;
}

.view-name {
  flex: 0 0 10.5em;
  color: var(--muted);
  font-size: 15px;
  font-weight: 700;
}

.view-style .sd-select {
  flex: 1;
  min-width: 0;
}

.pair {
  display: flex;
  align-items: center;
  gap: 10px;
}

.pair .sd-select {
  flex: 1;
}

.pair .wind-above {
  flex: none;
  width: 7em;
}

.to {
  color: var(--muted);
  font-size: 15px;
  font-weight: 700;
}

@media (max-width: 760px) {
  .grid {
    grid-template-columns: 1fr;
  }
}
</style>
