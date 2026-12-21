<script setup lang="ts">
import { Images, RefreshCw, WifiOff } from 'lucide-vue-next'
import type { PhotoProviderSettings, PhotoSourceSettings, PhotosSettingsStatus } from '../../../shared/settings'
import PhotoPoolsSection from '~/components/photos/PhotoPoolsSection.vue'
import { requestFailure } from '~/utils/remote'
import {
  SERVER_UNREACHABLE,
  bytesLabel,
  cachePercent,
  transcodingLabel,
} from '~/utils/settings'
import '~/assets/settings-cards.css'

// The Photos tab (architecture §7.6): the photo frame's own settings, how full
// the cache is and how the clips are doing, then a card for each source with
// its status and, behind Edit, its settings (issue 236). After the sources come
// the feeds, "Your pools", where a person mixes sources into pools of their own
// (PhotoPoolsSection), and sharing, with the photos sent to the wall from a
// phone (SettingsSharedPhotos). The status is asked for again every 15 seconds
// while the tab is open; the settings are read once, so a form being filled in
// isn't pulled from under the person. No secret is sent here. "Refresh now"
// lists every source again.

useHead({ title: 'Photos · Settings' })

const { data: photos, failed, reload } = usePolledFetch<PhotosSettingsStatus>('/api/settings/photos', 15_000)
const { data: settings, failed: settingsFailed } = useSettingsRead<PhotoSourceSettings>('/api/settings/photo-settings')

const pin = usePinRequest(SERVER_UNREACHABLE)
const refreshing = ref(false)
const refreshError = ref<string | null>(null)

/** Lists every source again now, waits for the server to finish, then shows what it found. */
async function refreshNow() {
  if (refreshing.value) return
  refreshing.value = true
  refreshError.value = null
  try {
    // Refused for want of a PIN: the dialog is open, and this runs again once a PIN is accepted.
    const done = await pin.guard(headers => $fetch('/api/settings/photos/refresh', { method: 'POST', headers }), refreshNow)
    if (done) await reload()
  } catch (caught) {
    const { status, message } = requestFailure(caught)
    // A 409 says why in the server's own words (no photos block).
    refreshError.value = status === null ? SERVER_UNREACHABLE : status === 409 && message ? message : 'The server couldn\'t list the photos'
  } finally {
    refreshing.value = false
  }
}

const configured = computed(() => photos.value?.configured ? photos.value : null)
const percent = computed(() => configured.value ? cachePercent(configured.value.cache_bytes, configured.value.cache_max_bytes) : 0)

/** The cache by kind, in the order the page reads them. */
const cacheParts = computed(() => {
  const bytes = configured.value?.cache_by_kind
  return [
    { key: 'photo', label: 'Photos', bytes: bytes?.photo ?? 0 },
    { key: 'animation', label: 'Animations', bytes: bytes?.animation ?? 0 },
    { key: 'video', label: 'Videos', bytes: bytes?.video ?? 0 },
  ]
})
const moreUnplayable = computed(() => configured.value ? Math.max(0, configured.value.unplayable_count - configured.value.unplayable.length) : 0)

const providers = computed(() => configured.value?.providers ?? [])

/** How a source's own feed is doing. Its id is the source's name. */
function providerOf(id: string): PhotoProviderSettings | null {
  return providers.value.find(provider => provider.id === id) ?? null
}

/** Each save applies at once: the forms take the settings as they are now, and the sources' status is read again. */
function saved(next: PhotoSourceSettings) {
  settings.value = next
  void reload()
}
</script>

<template>
  <div class="photos">
    <div class="toolbar">
      <p class="intro">
        Where the photo frame's pictures come from, and how much of the cache they use.
      </p>
      <p v-if="failed" class="unreachable" role="status" data-testid="unreachable">
        <AppIcon :icon="WifiOff" :size="20" />
        {{ SERVER_UNREACHABLE }}
      </p>
      <SettingsPillButton variant="primary" :disabled="refreshing || !configured" data-testid="refresh" @click="refreshNow">
        <AppIcon :icon="RefreshCw" :size="20" :class="{ spinning: refreshing }" />
        {{ refreshing ? 'Refreshing…' : 'Refresh now' }}
      </SettingsPillButton>
    </div>

    <SettingsNotice v-if="refreshError" tone="error" data-testid="refresh-error">
      {{ refreshError }}
    </SettingsNotice>

    <p v-if="!photos && !failed" class="empty" data-testid="loading">
      Loading&hellip;
    </p>

    <SettingsPlaceholder v-else-if="photos && !photos.configured" :icon="Images" title="Photo frame is off" data-testid="photos-off">
      The photo frame isn't set up, so it has nothing to show. Set up a folder of pictures, an Immich server or Unsplash below.
    </SettingsPlaceholder>

    <template v-if="configured">
      <SettingsNotice v-if="configured.google_ignored" data-testid="google-ignored">
        The google block in the config is ignored: Google Photos isn't supported yet.
      </SettingsNotice>
    </template>

    <SettingsNotice v-if="settingsFailed && !settings" tone="error" data-testid="photo-settings-unreachable">
      The photo settings couldn't be read, so they can't be changed here now. Reload the page to try again.
    </SettingsNotice>

    <SettingsCard v-if="settings" data-testid="photo-frame-card">
      <SettingsCardHead title="Photo frame">
        <code>photos</code> and <code>photos.video</code>
      </SettingsCardHead>
      <SettingsPhotoFrameForm :settings="settings" :pin="pin" @saved="saved" />
    </SettingsCard>

    <template v-if="configured">

      <SettingsCard data-testid="cache-card">
        <header class="head">
          <h2 class="name">
            Cache
          </h2>
          <p class="size" data-testid="cache-size">
            {{ bytesLabel(configured.cache_bytes) }} of {{ bytesLabel(configured.cache_max_bytes) }}
          </p>
        </header>
        <div
          class="bar"
          role="meter"
          aria-label="Cache used"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuenow="percent"
          :aria-valuetext="`${percent}% of the cache is used`"
          :data-full="percent >= 90"
          data-testid="cache-bar"
        >
          <span class="fill" :style="{ width: `${percent}%` }" />
        </div>
        <p class="hint">
          The photos are kept rendered, ready to show. When the cache is full, the ones shown longest ago are deleted first.
        </p>
        <dl class="facts" data-testid="cache-by-kind">
          <div v-for="part in cacheParts" :key="part.label" class="fact">
            <dt>{{ part.label }}</dt>
            <dd :data-testid="`cache-${part.key}`">
              {{ bytesLabel(part.bytes) }}
            </dd>
          </div>
        </dl>
      </SettingsCard>

      <SettingsCard data-testid="media-card">
        <header class="head">
          <h2 class="name">
            Videos and animations
          </h2>
        </header>
        <p class="hint">
          Each clip is made once, in the background, one at a time. Until it is ready the frame passes it over and shows the next item.
        </p>
        <SettingsNotice v-if="!configured.transcoding.available" data-testid="no-ffmpeg">
          ffmpeg isn't installed, so videos are left out and animations show as stills.
        </SettingsNotice>
        <dl class="facts">
          <div class="fact">
            <dt>Clip queue</dt>
            <dd data-testid="transcoding">
              {{ transcodingLabel(configured.transcoding) }}
            </dd>
          </div>
        </dl>
        <section aria-labelledby="unplayable-title">
          <h3 id="unplayable-title" class="subhead">
            Left out
          </h3>
          <ul v-if="configured.unplayable.length > 0" class="items" data-testid="unplayable">
            <li v-for="item in configured.unplayable" :key="item.id" class="item" data-testid="unplayable-item">
              <span class="item-name">{{ item.name }}</span>
              <span class="item-sub">{{ item.feed_name }} · {{ item.kind === 'video' ? 'Video' : 'Animation' }}</span>
              <span class="item-sub">{{ item.reason }}</span>
            </li>
          </ul>
          <p v-else class="hint" data-testid="no-unplayable">
            Nothing to report: every video and animation can be played.
          </p>
          <p v-if="moreUnplayable > 0" class="hint" data-testid="unplayable-more">
            and {{ moreUnplayable.toLocaleString('en-GB') }} more
          </p>
        </section>
      </SettingsCard>
    </template>

    <template v-if="settings">
      <SettingsPhotoSourceCard title="Immich" about="Photos from your own Immich server." :on="Boolean(settings.photos?.immich)" :provider="providerOf('immich')" editable data-testid="immich-card">
        <SettingsImmichForm :settings="settings" :pin="pin" @saved="saved" />
      </SettingsPhotoSourceCard>
      <SettingsPhotoSourceCard title="Unsplash" about="Free photography, with an access key from unsplash.com." :on="Boolean(settings.photos?.unsplash)" :provider="providerOf('unsplash')" editable data-testid="unsplash-card">
        <SettingsUnsplashForm :settings="settings" :pin="pin" @saved="saved" />
      </SettingsPhotoSourceCard>
      <SettingsPhotoSourceCard title="Local folder" about="A folder of pictures on the server." :on="Boolean(settings.photos?.local)" :provider="providerOf('local')" editable data-testid="local-card">
        <SettingsLocalFolderForm :settings="settings" :pin="pin" @saved="saved" />
      </SettingsPhotoSourceCard>

      <SettingsCard data-testid="feeds-card">
        <SettingsCardHead title="Photo feeds">
          <code>photos.feeds</code>. A feed's id is chosen when it is added and never changes.
        </SettingsCardHead>
        <SettingsPhotoFeedsEditor :settings="settings" :providers="providers" :pin="pin" @saved="saved" />
      </SettingsCard>
    </template>

    <!-- The settings couldn't be read: how each source and feed is doing still shows. -->
    <template v-else-if="settingsFailed">
      <SettingsPhotoSourceCard v-for="provider in providers" :key="provider.id" :title="provider.name" about="" on :provider="provider" :editable="false" data-testid="provider-card" />
    </template>

    <PhotoPoolsSection v-if="configured" />

    <SettingsPhotoSourceCard v-if="settings" title="Sharing to the wall" about="Photos and videos sent from a phone." :on="settings.share.enabled" :provider="providerOf('shared')" :status="{ label: settings.share.enabled ? 'On' : 'Off', tone: settings.share.enabled ? 'ok' : 'off', detail: null }" editable data-testid="share-card">
      <SettingsShareForm :settings="settings" :pin="pin" @saved="saved" />
    </SettingsPhotoSourceCard>

    <!-- Shown whenever sharing is on, also with no photos block, and not at all when it is off. -->
    <SettingsSharedPhotos />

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
.photos {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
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

.spinning {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .spinning {
    animation: none;
  }
}

.empty {
  margin: 0;
  padding: 48px 0;
  color: var(--muted);
  font-family: var(--font-display);
  font-size: 28px;
  text-align: center;
}

.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 24px;
}

.name {
  margin: 0;
  overflow-wrap: anywhere;
  font-family: var(--font-display);
  font-size: 32px;
  font-weight: 400;
  line-height: 1.1;
}

.size {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
}

/* The cache against its cap. The accent fills the track; a nearly full one turns to the darker ink, so it is not told by colour alone: the figure beside it says it too. */
.bar {
  height: 16px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--bg);
}

.fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--accent2);
  transition: width 0.4s ease;
}

.bar[data-full='true'] .fill {
  background: var(--accent-ink);
}

.hint {
  margin: 0;
  color: var(--muted);
  font-size: 15px;
  font-weight: 500;
}

.subhead {
  margin: 0 0 8px;
  font-size: 16px;
  font-weight: 700;
}

.items {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0 0 8px;
  padding: 0;
  list-style: none;
}

.item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 12px 18px;
  border-radius: 20px;
  background: var(--bg);
}

.item-name {
  overflow-wrap: anywhere;
  font-size: 16px;
  font-weight: 700;
}

.item-sub {
  color: var(--muted);
  font-size: 14px;
  font-weight: 500;
  overflow-wrap: anywhere;
}

.facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 16px;
  margin: 0;
  padding: 18px 24px;
  border-radius: 24px;
  background: var(--bg);
}

.fact {
  min-width: 0;
}

dt {
  color: var(--muted);
  font-size: 14px;
  font-weight: 700;
}

dd {
  margin: 4px 0 0;
  font-size: 18px;
  font-weight: 700;
  overflow-wrap: anywhere;
}
</style>
