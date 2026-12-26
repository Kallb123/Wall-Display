<script setup lang="ts">
import { Plus, WifiOff } from 'lucide-vue-next'
import type { DisplayPreferencePart } from '~/utils/preferences'
import type { BehaviourSettings, DisplayPreferences, DisplayPreferencesEntry, DisplaySetupStatus, DisplayStatus, PreferencesStatus, PreferencesUpdate, SharedPreferences } from '../../../shared/settings'
import type { WeatherResponse, WeatherSnapshot } from '../../../shared/weather'
import { isOverlayShowing, overlayIcon } from '~/utils/overlay'
import { preferenceFailure, styleSummary } from '~/utils/preferences'
import {
  SERVER_UNREACHABLE,
  monitorPowerWarning,
  monitorSummary,
  mqttLinkChip,
  photoSourceLabel,
  remotesChip,
  screenLabel,
  shownMonthLabel,
  wallPageChip,
} from '~/utils/settings'

// The Displays tab (architecture §7.6): what each display is showing and
// whether it is connected, read live from the server every 5 seconds. Under
// that status each card has its settings in sections that start closed (issue
// 236): Look, Schedule and timing (both its preferences, PR 5.6), Setup (its
// name, where it starts and its monitor, issue 207) and Pi agent. The "Every
// display" card has what they all share: the presence and brightness
// policies, the brightness curve and the button. The settings are read once
// (not polled, so a form being edited is never pulled from under the person)
// and each Save answers with the new status.

useHead({ title: 'Displays · Settings' })

const now = useNow(30_000)
const { data: displays, failed } = usePolledFetch<DisplayStatus[]>('/api/settings/displays', 5_000)
const { data: behaviour } = useSettingsRead<BehaviourSettings>('/api/settings/behaviour-settings')

const { choices: layoutChoices, nameOf: layoutNameOf } = useLayoutLibrary()
const pin = usePinRequest(SERVER_UNREACHABLE)

/** The schedule library, by name, for each display's Schedule choice. Read once, with the preferences. */
const schedules = ref<{ id: string, name: string }[] | null>(null)
onMounted(async () => {
  try {
    schedules.value = (await $fetch<{ id: string, name: string }[]>('/api/schedules')).map(({ id, name }) => ({ id, name }))
  } catch {
    // The choice then lists only None and the schedule chosen now.
  }
})

/** The weather, for the unit the wind threshold is in. Read once. */
const weather = ref<WeatherSnapshot | null>(null)
onMounted(async () => {
  try {
    weather.value = (await $fetch<WeatherResponse>('/api/weather'))?.weather ?? null
  } catch {
    // The form then says the unit is Home Assistant's.
  }
})

/** The preferences as the server has them, or null until they have been read. */
const preferences = ref<PreferencesStatus | null>(null)
const preferencesFailed = ref(false)

async function loadPreferences() {
  try {
    preferences.value = await $fetch<PreferencesStatus>('/api/settings/preferences')
    preferencesFailed.value = false
  } catch {
    preferencesFailed.value = true
  }
}

onMounted(loadPreferences)

/** The preferences, for the Every display card, which needs a display to be about. */
const sharedPreferences = computed(() => preferences.value && preferences.value.displays.length > 0 ? preferences.value : null)

/** The displays' setup as the server has it (read once, like the preferences), or null until it has been read. */
const setup = ref<DisplaySetupStatus | null>(null)
const setupEntry = (id: string) => setup.value?.displays.find(display => display.id === id)

onMounted(async () => {
  try {
    setup.value = await $fetch<DisplaySetupStatus>('/api/settings/display-settings')
  } catch {
    // The cards then have no Setup panel, and "Add display" is not offered.
  }
})

const adding = ref(false)
/** What happened to a display that was added or has gone from the list. */
const setupNote = ref<string | null>(null)

/** A setup write answered: take the new status. An add or a remove also changes the Preferences, so those are read again. */
function onSetupSaved(status: DisplaySetupStatus, note?: string) {
  const changed = status.displays.length !== setup.value?.displays.length
  setup.value = status
  if (note) setupNote.value = note
  if (changed) {
    adding.value = false
    void loadPreferences()
  }
}

function startAdding() {
  setupNote.value = null
  adding.value = true
}

const entryFor = (id: string): DisplayPreferencesEntry | undefined => preferences.value?.displays.find(entry => entry.id === id)

// Each form is its own scope: `shared`, or `<part>:<display id>`.
const SHARED = 'shared'
const DISPLAY_PARTS: readonly DisplayPreferencePart[] = ['look', 'timing']
const displayScope = (part: DisplayPreferencePart, id: string) => `${part}:${id}`
const savingScopes = ref<Record<string, boolean>>({})
/** What the server refused, key by key, until the next save of that form. `_` is a problem with the whole request. */
const refusals = ref<Record<string, Record<string, string>>>({})
const saveOutcomes = ref<Record<string, { tone: 'note' | 'error', text: string }>>({})
const NO_ERRORS: Record<string, string> = {}

/** Sends one form's update (a save or a reset) and takes the status the server answers with. */
async function savePreferences(scope: string, update: PreferencesUpdate<DisplayPreferences> | PreferencesUpdate<SharedPreferences>) {
  if (savingScopes.value[scope]) return
  const url = scope === SHARED ? '/api/settings/preferences/shared' : `/api/settings/preferences/displays/${encodeURIComponent(scope.slice(scope.indexOf(':') + 1))}`
  savingScopes.value[scope] = true
  refusals.value = { ...refusals.value, [scope]: NO_ERRORS }
  saveOutcomes.value = Object.fromEntries(Object.entries(saveOutcomes.value).filter(([key]) => key !== scope))
  try {
    // Refused for want of a PIN: the dialog is open, and this runs again once a PIN is accepted.
    const done = await pin.guard(headers => $fetch<PreferencesStatus>(url, { method: 'PUT', body: update, headers }), () => savePreferences(scope, update))
    if (done) {
      preferences.value = done.value
      saveOutcomes.value[scope] = { tone: 'note', text: 'Saved. The wall picks it up straight away.' }
    }
  } catch (caught) {
    const { status, message, fields } = preferenceFailure(caught)
    if (status === 400) {
      refusals.value[scope] = Object.keys(fields).length ? fields : { _: message ?? 'The server refused those values' }
      saveOutcomes.value[scope] = { tone: 'error', text: message ?? 'The server refused those values' }
    } else {
      saveOutcomes.value[scope] = { tone: 'error', text: status === null ? SERVER_UNREACHABLE : 'The server couldn\'t save those' }
    }
  } finally {
    savingScopes.value[scope] = false
  }
}

const THEME_LABELS = { light: 'Light', dark: 'Dark' } as const

function overlayOf(display: DisplayStatus) {
  return isOverlayShowing(display.state.overlay, now.value) ? display.state.overlay : null
}
</script>

<template>
  <div class="displays">
    <div class="toolbar">
      <p class="intro">
        What each display is showing now, and whether it can be reached.
      </p>
      <p v-if="failed" class="unreachable" role="status" data-testid="unreachable">
        <AppIcon :icon="WifiOff" :size="20" />
        {{ SERVER_UNREACHABLE }}
      </p>
      <div class="toolbar-actions">
        <SettingsPillButton v-if="setup" :disabled="adding" data-testid="display-add-open" @click="startAdding">
          <AppIcon :icon="Plus" :size="20" />
          Add display
        </SettingsPillButton>
      </div>
    </div>

    <SettingsNotice v-if="setupNote" data-testid="display-setup-note">
      {{ setupNote }}
    </SettingsNotice>

    <SettingsCard v-if="adding && setup" data-testid="display-add-card">
      <header class="head">
        <div class="titles">
          <h2 class="name">
            Add display
          </h2>
          <p class="meta">
            A new wall, with its own address
          </p>
        </div>
      </header>
      <SettingsDisplayAdd :status="setup" :pin="pin" @saved="onSetupSaved" @cancel="adding = false" />
    </SettingsCard>

    <p v-if="!displays && !failed" class="empty" data-testid="loading">
      Loading&hellip;
    </p>
    <p v-else-if="displays?.length === 0" class="empty" data-testid="no-displays">
      No displays are set up in the config.
    </p>

    <SettingsCard v-for="display in displays ?? []" :key="display.id" :data-display="display.id" data-testid="display-card">
      <header class="head">
        <div class="titles">
          <h2 class="name" data-testid="display-name">
            {{ display.name }}
          </h2>
          <p class="meta">
            <code class="id" data-testid="display-id">{{ display.id }}</code>
            {{ THEME_LABELS[display.theme] }} theme · {{ styleSummary(display.style, display.styles) }}
          </p>
        </div>
      </header>

      <div class="panels">
        <section class="panel" aria-label="Connections">
          <h3 class="subhead">
            Connections
          </h3>
          <dl class="rows">
            <div class="row">
              <dt>Wall page</dt>
              <dd data-testid="display-wall">
                <SettingsStatusChip :status="wallPageChip(display.sockets.display)" />
              </dd>
            </div>
            <div class="row">
              <dt>Remotes</dt>
              <dd data-testid="display-remotes">
                <SettingsStatusChip :status="remotesChip(display.sockets.remote)" />
              </dd>
            </div>
            <div class="row">
              <dt>MQTT</dt>
              <dd data-testid="display-mqtt">
                <SettingsStatusChip :status="mqttLinkChip(display.mqtt, display.mqtt_error)" />
              </dd>
            </div>
          </dl>
        </section>

        <section class="panel" aria-label="On the wall now">
          <h3 class="subhead">
            On the wall now
          </h3>
          <dl class="rows">
            <div class="row">
              <dt>Layout</dt>
              <dd data-testid="display-view">
                {{ layoutNameOf(display.state) }}
              </dd>
            </div>
            <div class="row">
              <dt>Screen</dt>
              <dd data-testid="display-screen">
                {{ screenLabel(display.state.screen) }}
              </dd>
            </div>
            <div class="row">
              <dt>Brightness</dt>
              <dd data-testid="display-brightness">
                {{ display.state.brightness }}%
              </dd>
            </div>
            <div class="row">
              <dt>Month shown</dt>
              <dd data-testid="display-month">
                {{ shownMonthLabel(display.state.month) }}
              </dd>
            </div>
            <div class="row">
              <dt>Photos from</dt>
              <dd data-testid="display-photos">
                {{ photoSourceLabel(display.state.photo_source) }}
              </dd>
            </div>
          </dl>
        </section>
      </div>

      <div v-if="overlayOf(display)" class="message" data-testid="display-overlay">
        <span class="message-icon">
          <AppIcon :icon="overlayIcon(overlayOf(display)!.icon)" :size="24" />
        </span>
        <p class="message-text">
          <span class="message-label">Message on the wall</span>
          {{ overlayOf(display)!.text }}
        </p>
      </div>

      <section v-if="display.monitor" class="panel" aria-label="Monitor" data-testid="display-monitor">
        <h3 class="subhead">
          Monitor
        </h3>
        <p class="monitor-line" data-testid="display-monitor-line">
          Monitor: {{ monitorSummary(display.monitor) }}
        </p>
        <p v-if="display.monitor.last_error" class="monitor-error" data-testid="display-monitor-error">
          {{ display.monitor.last_error }}
        </p>
        <SettingsNotice v-if="monitorPowerWarning(display)" tone="error" class="monitor-warning" data-testid="display-monitor-warning">
          {{ monitorPowerWarning(display) }}
        </SettingsNotice>
      </section>

      <SettingsPresencePanel :display-id="display.id" />

      <SettingsOpenOnDevice :id="display.id" :name="display.name" />

      <template v-if="entryFor(display.id)">
        <SettingsDisplayPreferencesForm
          v-for="part in DISPLAY_PARTS"
          :key="part"
          :part="part"
          :entry="entryFor(display.id)!"
          :alarm-configured="preferences!.alarm_configured"
          :schedules="schedules"
          :weather="weather"
          :saving="savingScopes[displayScope(part, display.id)] ?? false"
          :errors="refusals[displayScope(part, display.id)] ?? NO_ERRORS"
          @submit="savePreferences(displayScope(part, display.id), $event)"
        >
          <SettingsNotice v-if="saveOutcomes[displayScope(part, display.id)]" :tone="saveOutcomes[displayScope(part, display.id)]!.tone" data-testid="preferences-outcome">
            {{ saveOutcomes[displayScope(part, display.id)]!.text }}
          </SettingsNotice>
        </SettingsDisplayPreferencesForm>
      </template>

      <SettingsDisplaySetupPanel v-if="setupEntry(display.id)" :setup="setupEntry(display.id)!" :status="setup!" :pin="pin" @saved="onSetupSaved" />

      <SettingsPiPanel :display-id="display.id" :pin="pin" />
    </SettingsCard>

    <SettingsCard v-if="sharedPreferences || behaviour" data-testid="shared-card">
      <header class="head">
        <div class="titles">
          <h2 class="name">
            Every display
          </h2>
          <p class="meta">
            What all the displays share
          </p>
        </div>
      </header>
      <template v-if="sharedPreferences">
        <SettingsSharedPreferencesForm
          :entry="sharedPreferences.shared"
          :mqtt-configured="sharedPreferences.mqtt_configured"
          :layouts="layoutChoices"
          :saving="savingScopes[SHARED] ?? false"
          :errors="refusals[SHARED] ?? NO_ERRORS"
          @submit="savePreferences(SHARED, $event)"
        />
        <SettingsNotice v-if="saveOutcomes[SHARED]" :tone="saveOutcomes[SHARED]!.tone" data-testid="preferences-outcome">
          {{ saveOutcomes[SHARED]!.text }}
        </SettingsNotice>
      </template>

      <template v-if="behaviour">
        <section class="panel" aria-label="Brightness curve" data-testid="curve-card">
          <h3 class="subhead">
            Brightness curve
          </h3>
          <p class="panel-hint">
            How bright auto brightness makes the screen in each light.
          </p>
          <SettingsCurveForm :settings="behaviour" :pin="pin" @saved="behaviour = $event" />
        </section>

        <section class="panel" aria-label="Button" data-testid="button-card">
          <h3 class="subhead">
            Button
          </h3>
          <p class="panel-hint">
            What each press of the button on the Pi does.
          </p>
          <SettingsButtonForm :settings="behaviour" :pin="pin" @saved="behaviour = $event" />
        </section>
      </template>
    </SettingsCard>

    <SettingsNotice v-if="preferencesFailed && !preferences" tone="error" data-testid="preferences-failed">
      The preferences couldn't be read from the server.
    </SettingsNotice>

    <SettingsPinDialog
      v-if="pin.pinNeeded.value"
      :message="pin.pinMessage.value"
      :checking="pin.checkingPin.value"
      @submit="pin.submitPin"
      @cancel="pin.cancelPin"
    />
  </div>
</template>

<style scoped>
.displays {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 12px 20px;
}

.intro {
  flex: 1;
  min-width: 260px;
  margin: 0;
  padding-top: 12px;
  color: var(--muted);
  font-size: 17px;
  font-weight: 500;
}

.unreachable {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding-top: 14px;
  color: var(--muted);
  font-size: 14px;
  font-weight: 700;
}

.toolbar-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: flex-end;
  gap: 12px;
}

.empty {
  margin: 0;
  padding: 48px 0;
  color: var(--muted);
  font-family: var(--font-display);
  font-size: 28px;
  text-align: center;
}

.name {
  margin: 0;
  overflow-wrap: anywhere;
  font-family: var(--font-display);
  font-size: 32px;
  font-weight: 400;
  line-height: 1.1;
}

.meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  margin: 8px 0 0;
  color: var(--muted);
  font-size: 15px;
  font-weight: 700;
}

.id {
  padding: 2px 12px;
  border-radius: var(--radius-pill);
  background: var(--bg);
  font-family: inherit;
  font-size: 14px;
}

.panels {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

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

.panel-hint {
  margin: 0 0 16px;
  color: var(--muted);
  font-size: 15px;
  font-weight: 600;
}

.monitor-line,
.monitor-error {
  margin: 0;
  overflow-wrap: anywhere;
  font-size: 17px;
  font-weight: 700;
}

.monitor-error {
  margin-top: 8px;
  color: var(--muted);
  font-size: 15px;
}

.monitor-warning {
  margin-top: 12px;
  background: var(--panel);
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

/* The chips sit on the page-coloured panel, so they take the card's colour to stand out from it. */
.row :deep(.chip) {
  align-items: flex-end;
}

.message {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px 20px;
  border-radius: 24px;
  background: var(--panel);
  color: var(--panel-text);
}

.message-icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: var(--accent);
  color: var(--on-accent);
}

.message-text {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
  font-size: 17px;
  font-weight: 700;
}

.message-label {
  display: block;
  color: var(--panel-muted);
  font-size: 14px;
  font-weight: 700;
}

@media (max-width: 760px) {
  .panels {
    grid-template-columns: 1fr;
  }
}
</style>
