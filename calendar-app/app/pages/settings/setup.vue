<script setup lang="ts">
import { WifiOff } from 'lucide-vue-next'
import type { BehaviourSettings, HomeAssistantFeatureSettings, PhotoSourceSettings, SetupStatus } from '../../../shared/settings'
import { SERVER_UNREACHABLE } from '~/utils/settings'

// The Setup tab: everything else the config sets up that the other tabs don't
// show, so the settings page lists every option. The connections, people and
// groups, the time zone and events kept, the button, the brightness curve and
// the Home Assistant features (weather, next alarm, kitchen timers, cameras and
// triggers) and the photo sources (the frame, Immich, Unsplash, the folder, the
// feeds and sharing) are edited here, and each save applies at once (issue 207).
// The Backup card downloads all of it, with the database's settings, as a zip,
// and imports such a zip (or a config.yaml), after which the cards load again.

useHead({ title: 'Setup · Settings' })

const setup = ref<SetupStatus | null>(null)
const features = ref<HomeAssistantFeatureSettings | null>(null)
const behaviour = ref<BehaviourSettings | null>(null)
const photos = ref<PhotoSourceSettings | null>(null)
const failed = ref(false)

/** Bumped after an import, so every card (and the editors that load their own settings) starts again. */
const generation = ref(0)

async function load() {
  try {
    const [status, haFeatures, behaviourSettings, photoSettings] = await Promise.all([
      $fetch<SetupStatus>('/api/settings/setup'),
      $fetch<HomeAssistantFeatureSettings>('/api/settings/home-assistant-settings'),
      $fetch<BehaviourSettings>('/api/settings/behaviour-settings'),
      $fetch<PhotoSourceSettings>('/api/settings/photo-settings'),
    ])
    setup.value = status
    features.value = haFeatures
    behaviour.value = behaviourSettings
    photos.value = photoSettings
  } catch {
    failed.value = true
  }
}

onMounted(load)

async function reload() {
  await load()
  generation.value += 1
}

// One PIN request for these editors: a missing PIN opens the dialog once, and each refused save is tried again.
const pin = usePinRequest(SERVER_UNREACHABLE)
</script>

<template>
  <div class="setup">
    <div class="toolbar">
      <p class="intro">
        The rest of what the wall is set up with: connections, people, the time zone, the button, the brightness curve, the Home Assistant features and the photo sources. Each save applies at once, with no restart.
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
      <div :key="generation" class="cards">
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

        <template v-if="photos">
          <SettingsCard data-testid="setup-photo-frame">
            <header class="head">
              <h2 class="name">
                Photo frame
              </h2>
              <p class="where">
                <code>photos</code> and <code>photos.video</code>. How often the photo changes is on the Preferences tab.
              </p>
            </header>
            <SettingsPhotoFrameForm :settings="photos" :pin="pin" @saved="photos = $event" />
          </SettingsCard>

          <div class="pair">
            <SettingsCard data-testid="setup-immich">
              <header class="head">
                <h2 class="name">
                  Immich
                </h2>
                <p class="where">
                  <code>photos.immich</code>. The address and key are never shown.
                </p>
              </header>
              <SettingsImmichForm :settings="photos" :pin="pin" @saved="photos = $event" />
            </SettingsCard>

            <SettingsCard data-testid="setup-unsplash">
              <header class="head">
                <h2 class="name">
                  Unsplash
                </h2>
                <p class="where">
                  <code>photos.unsplash</code>. The key is never shown.
                </p>
              </header>
              <SettingsUnsplashForm :settings="photos" :pin="pin" @saved="photos = $event" />
            </SettingsCard>
          </div>

          <div class="pair">
            <SettingsCard data-testid="setup-local">
              <header class="head">
                <h2 class="name">
                  Local folder
                </h2>
                <p class="where">
                  <code>photos.local</code>
                </p>
              </header>
              <SettingsLocalFolderForm :settings="photos" :pin="pin" @saved="photos = $event" />
            </SettingsCard>

            <SettingsCard data-testid="setup-share">
              <header class="head">
                <h2 class="name">
                  Sharing to the wall
                </h2>
                <p class="where">
                  <code>share</code>
                </p>
              </header>
              <SettingsShareForm :settings="photos" :pin="pin" @saved="photos = $event" />
            </SettingsCard>
          </div>

          <SettingsCard data-testid="setup-feeds">
            <header class="head">
              <h2 class="name">
                Photo feeds
              </h2>
              <p class="where">
                <code>photos.feeds</code>. A feed's id is chosen when it is added and never changes.
              </p>
            </header>
            <SettingsPhotoFeedsEditor :settings="photos" :pin="pin" @saved="photos = $event" />
          </SettingsCard>
        </template>
      </div>

      <SettingsCard data-testid="setup-backup">
        <header class="head">
          <h2 class="name">
            Backup
          </h2>
          <p class="where">
            Everything this wall is set up with, in one zip, and bringing one in.
          </p>
        </header>
        <SettingsBackupExport :pin="pin" />
        <SettingsBackupImport :pin="pin" @imported="reload" />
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

/* Only there to start the cards again after an import: laid out as if it weren't. */
.cards {
  display: contents;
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

@media (max-width: 760px) {
  .pair {
    grid-template-columns: 1fr;
  }
}
</style>
