<script setup lang="ts">
import { Plus } from 'lucide-vue-next'
import type { PhotoProviderSettings, PhotoSourceSettings } from '../../../shared/settings'
import { photoFeedSummary } from '~/utils/photoEditors'
import { providerChip } from '~/utils/settings'
import '~/assets/setup-editors.css'

// The photo feeds on the Photos tab (issue 207): named pools of photos from one
// source each, beyond the sources' own, each with how it is doing. Add, edit and
// remove, each saved at once.

const props = defineProps<{
  settings: PhotoSourceSettings
  /** How the sources and feeds are doing, by id. A feed just added isn't there yet. */
  providers: PhotoProviderSettings[]
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [settings: PhotoSourceSettings] }>()

const feeds = computed(() => props.settings.photos?.feeds ?? [])
const providerOf = (id: string) => props.providers.find(provider => provider.id === id) ?? null
/** The feed being edited, `new` for the form that adds one, or nothing. */
const openId = ref<string | null>(null)
const note = ref<string | null>(null)

function toggle(id: string) {
  openId.value = openId.value === id ? null : id
  note.value = null
}

function saved(settings: PhotoSourceSettings, text?: string) {
  emit('saved', settings)
  if (text) {
    openId.value = null
    note.value = text
  }
}
</script>

<template>
  <div class="se-form" data-testid="feeds-editor">
    <p v-if="feeds.length === 0 && openId !== 'new'" class="se-none" data-testid="setup-no-feeds">
      No feeds beyond the sources' own. A feed shows part of a source, such as one Immich album or one Unsplash search.
    </p>
    <ul v-if="feeds.length" class="se-list">
      <li v-for="feed in feeds" :key="feed.id" :data-provider="feed.id" data-testid="setup-feed">
        <div class="se-item feed-item">
          <div class="se-item-text">
            <span class="se-item-title">{{ feed.name ?? feed.id }} <code class="se-id">{{ feed.id }}</code></span>
            <span class="se-sub">{{ photoFeedSummary(feed) }}</span>
          </div>
          <SettingsStatusChip v-if="providerOf(feed.id)" :status="providerChip(providerOf(feed.id)!)" data-testid="provider-status" />
          <SettingsPillButton :aria-expanded="openId === feed.id" data-testid="feed-edit" @click="toggle(feed.id)">
            {{ openId === feed.id ? 'Close' : 'Edit' }}
          </SettingsPillButton>
        </div>
        <SettingsPhotoProviderStatus v-if="providerOf(feed.id)" :provider="providerOf(feed.id)!" class="feed-status" />
        <SettingsPhotoFeedForm v-if="openId === feed.id" :key="feed.id" :feed="feed" :settings="settings" :pin="pin" class="open-form" @saved="saved" />
      </li>
    </ul>
    <SettingsNotice v-if="note" data-testid="feeds-note">
      {{ note }}
    </SettingsNotice>
    <SettingsPhotoFeedForm v-if="openId === 'new'" :feed="null" :settings="settings" :pin="pin" @saved="saved" @cancel="openId = null" />
    <div v-else>
      <SettingsPillButton data-testid="feed-add-open" @click="toggle('new')">
        <AppIcon :icon="Plus" :size="18" />
        Add feed
      </SettingsPillButton>
    </div>
  </div>
</template>

<style scoped>
.feed-item {
  flex-wrap: wrap;
}

.feed-item > .se-item-text {
  flex-basis: 220px;
}

.feed-status {
  margin-bottom: 16px;
}

.open-form {
  margin-bottom: 16px;
}
</style>
