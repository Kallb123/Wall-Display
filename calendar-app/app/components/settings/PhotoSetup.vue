<script setup lang="ts">
import type { PhotoSourceSettings } from '../../../shared/settings'
import '~/assets/settings-cards.css'

// The photo settings on the Photos tab (issue 207): the frame, Immich,
// Unsplash, the folder, sharing and the feeds. Each save applies at once, and
// says so (`saved`), for the page to read the sources' status again.

defineProps<{ pin: ReturnType<typeof usePinRequest> }>()

const emit = defineEmits<{ saved: [] }>()

const { data: photos } = useSettingsRead<PhotoSourceSettings>('/api/settings/photo-settings')

function saved(next: PhotoSourceSettings) {
  photos.value = next
  emit('saved')
}
</script>

<template>
  <div v-if="photos" class="sc-stack" data-testid="photo-setup">
    <SettingsCard data-testid="photo-frame-card">
      <SettingsCardHead title="Photo frame">
        <code>photos</code> and <code>photos.video</code>. How often the photo changes is on the Displays tab, under Every display.
      </SettingsCardHead>
      <SettingsPhotoFrameForm :settings="photos" :pin="pin" @saved="saved" />
    </SettingsCard>

    <div class="sc-pair">
      <SettingsCard data-testid="immich-card">
        <SettingsCardHead title="Immich">
          <code>photos.immich</code>. The address and key are never shown.
        </SettingsCardHead>
        <SettingsImmichForm :settings="photos" :pin="pin" @saved="saved" />
      </SettingsCard>

      <SettingsCard data-testid="unsplash-card">
        <SettingsCardHead title="Unsplash">
          <code>photos.unsplash</code>. The key is never shown.
        </SettingsCardHead>
        <SettingsUnsplashForm :settings="photos" :pin="pin" @saved="saved" />
      </SettingsCard>
    </div>

    <div class="sc-pair">
      <SettingsCard data-testid="local-card">
        <SettingsCardHead title="Local folder">
          <code>photos.local</code>
        </SettingsCardHead>
        <SettingsLocalFolderForm :settings="photos" :pin="pin" @saved="saved" />
      </SettingsCard>

      <SettingsCard data-testid="share-card">
        <SettingsCardHead title="Sharing to the wall">
          <code>share</code>
        </SettingsCardHead>
        <SettingsShareForm :settings="photos" :pin="pin" @saved="saved" />
      </SettingsCard>
    </div>

    <SettingsCard data-testid="feeds-card">
      <SettingsCardHead title="Photo feeds">
        <code>photos.feeds</code>. A feed's id is chosen when it is added and never changes.
      </SettingsCardHead>
      <SettingsPhotoFeedsEditor :settings="photos" :pin="pin" @saved="saved" />
    </SettingsCard>
  </div>
</template>
