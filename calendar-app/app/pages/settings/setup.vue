<script setup lang="ts">
import { Lock, WifiOff } from 'lucide-vue-next'
import type { BehaviourSettings, HomeAssistantFeatureSettings, SetupStatus } from '../../../shared/settings'
import { SERVER_UNREACHABLE } from '~/utils/settings'

// The Setup tab: everything else the config sets up that the other tabs don't
// show, so the settings page lists every option. The connections, people and
// groups, the time zone and events kept, the button, the brightness curve and
// the Home Assistant features (weather, next alarm, kitchen timers, cameras and
// triggers) are edited here, and each save applies at once (issue 207). The
// photo videos are still the config's, read only.

useHead({ title: 'Setup · Settings' })

const setup = ref<SetupStatus | null>(null)
const features = ref<HomeAssistantFeatureSettings | null>(null)
const behaviour = ref<BehaviourSettings | null>(null)
const failed = ref(false)

onMounted(async () => {
  try {
    const [status, haFeatures, behaviourSettings] = await Promise.all([
      $fetch<SetupStatus>('/api/settings/setup'),
      $fetch<HomeAssistantFeatureSettings>('/api/settings/home-assistant-settings'),
      $fetch<BehaviourSettings>('/api/settings/behaviour-settings'),
    ])
    setup.value = status
    features.value = haFeatures
    behaviour.value = behaviourSettings
  } catch {
    failed.value = true
  }
})

// One PIN request for these editors: a missing PIN opens the dialog once, and each refused save is tried again.
const pin = usePinRequest(SERVER_UNREACHABLE)
</script>

<template>
  <div class="setup">
    <div class="toolbar">
      <p class="intro">
        The rest of what the wall is set up with: connections, people, the time zone, the button, the brightness curve and the Home Assistant features. Each save applies at once, with no restart.
      </p>
      <p class="readonly">
        <AppIcon :icon="Lock" :size="18" />
        Photo videos are read only, for now
      </p>
    </div>

    <p v-if="failed" class="unreachable" role="status" data-testid="unreachable">
      <AppIcon :icon="WifiOff" :size="20" />
      {{ SERVER_UNREACHABLE }}
    </p>
    <p v-else-if="!setup" class="empty" data-testid="loading">
      Loading&hellip;
    </p>

    <template v-if="setup">
      <SettingsCard data-testid="setup-connections">
        <header class="head">
          <h2 class="name">
            Connections
          </h2>
          <p class="where">
            <code>homeassistant</code>, <code>mqtt</code> and <code>remote</code>. A save applies at once, with no restart. Secrets are never shown.
          </p>
        </header>
        <SettingsConnectionsEditor />
      </SettingsCard>

      <SettingsCard v-if="behaviour" data-testid="setup-general">
        <header class="head">
          <h2 class="name">
            General
          </h2>
          <p class="where">
            <code>timezone</code> and <code>sync</code>
          </p>
        </header>
        <SettingsGeneralForm :settings="behaviour" :pin="pin" @saved="behaviour = $event" />
      </SettingsCard>

      <SettingsCard data-testid="setup-people">
        <header class="head">
          <h2 class="name">
            People and groups
          </h2>
          <p class="where">
            <code>people</code> and <code>groups</code>. A save applies at once, with no restart. A person's or group's id is chosen when it is added and never changes.
          </p>
        </header>
        <SettingsPeopleEditor />
      </SettingsCard>

      <div v-if="behaviour" class="pair">
        <SettingsCard data-testid="setup-button">
          <header class="head">
            <h2 class="name">
              Button
            </h2>
            <p class="where">
              <code>button</code>
            </p>
          </header>
          <SettingsButtonForm :settings="behaviour" :pin="pin" @saved="behaviour = $event" />
        </SettingsCard>

        <SettingsCard data-testid="setup-curve">
          <header class="head">
            <h2 class="name">
              Brightness curve
            </h2>
            <p class="where">
              <code>policies.auto_brightness.curve</code>
            </p>
          </header>
          <SettingsCurveForm :settings="behaviour" :pin="pin" @saved="behaviour = $event" />
        </SettingsCard>
      </div>

      <div v-if="features" class="pair">
        <SettingsCard data-testid="setup-weather">
          <header class="head">
            <h2 class="name">
              Weather
            </h2>
            <p class="where">
              <code>weather</code>
            </p>
          </header>
          <SettingsPolledEntityForm feature="weather" :settings="features" :pin="pin" @saved="features = $event" />
        </SettingsCard>

        <SettingsCard data-testid="setup-alarm">
          <header class="head">
            <h2 class="name">
              Next alarm
            </h2>
            <p class="where">
              <code>alarm</code>, for the night view
            </p>
          </header>
          <SettingsPolledEntityForm feature="alarm" :settings="features" :pin="pin" @saved="features = $event" />
        </SettingsCard>
      </div>

      <SettingsCard v-if="features" data-testid="setup-timers">
        <header class="head">
          <h2 class="name">
            Kitchen timers
          </h2>
          <p class="where">
            <code>timers</code>
          </p>
        </header>
        <SettingsTimersForm :settings="features" :pin="pin" @saved="features = $event" />
      </SettingsCard>

      <SettingsCard v-if="setup.photo_video" data-testid="setup-photo-video">
        <header class="head">
          <h2 class="name">
            Photo videos
          </h2>
          <p class="where">
            <code>photos.video</code>
          </p>
        </header>
        <dl class="rows">
          <div class="row">
            <dt>Longest clip</dt>
            <dd data-testid="setup-video-max">
              {{ setup.photo_video.max_seconds }} s
            </dd>
          </div>
          <div class="row">
            <dt>Longer clips</dt>
            <dd data-testid="setup-video-long">
              {{ setup.photo_video.long === 'trim' ? 'Trimmed' : 'Left out' }}
            </dd>
          </div>
          <div class="row">
            <dt>Short clips</dt>
            <dd data-testid="setup-video-short">
              {{ setup.photo_video.loop_short ? 'Loop until the interval is up' : 'Hold the last frame' }}
            </dd>
          </div>
          <div class="row">
            <dt>Clip size</dt>
            <dd data-testid="setup-video-height">
              {{ setup.photo_video.max_height }}p
            </dd>
          </div>
        </dl>
      </SettingsCard>

      <SettingsCard v-if="features" data-testid="setup-cameras">
        <header class="head">
          <h2 class="name">
            Cameras
          </h2>
          <p class="where">
            <code>cameras</code>
          </p>
        </header>
        <SettingsCamerasEditor :settings="features" :pin="pin" @saved="features = $event" />
      </SettingsCard>

      <SettingsCard v-if="features" data-testid="setup-triggers">
        <header class="head">
          <h2 class="name">
            Triggers
          </h2>
          <p class="where">
            <code>triggers</code>
          </p>
        </header>
        <SettingsTriggersEditor :settings="features" :pin="pin" @saved="features = $event" />
      </SettingsCard>
    </template>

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
.setup {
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
  color: var(--muted);
  font-size: 17px;
  font-weight: 500;
}

.readonly {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 8px 16px;
  border-radius: var(--radius-pill);
  background: var(--surface);
  color: var(--muted);
  font-size: 14px;
  font-weight: 700;
}

.unreachable {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  color: var(--muted);
  font-size: 14px;
  font-weight: 700;
}

.empty {
  margin: 0;
  padding: 48px 0;
  color: var(--muted);
  font-family: var(--font-display);
  font-size: 28px;
  text-align: center;
}

.pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px;
}

.head {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.name {
  margin: 0;
  font-family: var(--font-display);
  font-size: 32px;
  font-weight: 400;
  line-height: 1.1;
}

.where {
  margin: 0;
  color: var(--muted);
  font-size: 14px;
  font-weight: 700;
}

code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.9em;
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
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--muted);
  font-size: 15px;
  font-weight: 700;
}

dd {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
  font-size: 17px;
  font-weight: 700;
  text-align: right;
}

@media (max-width: 760px) {
  .pair {
    grid-template-columns: 1fr;
  }

  .row {
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
  }

  dd {
    text-align: left;
  }
}
</style>
