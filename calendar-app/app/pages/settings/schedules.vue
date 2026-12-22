<script setup lang="ts">
import type { DisplaySettings } from '../../../shared/display'
import type { CustomLayout } from '../../../shared/layouts'
import type { PhotoFeedChoice, PhotosSettingsStatus, PreferencesStatus } from '../../../shared/settings'
import type { SpecialDay, SpecialDayScene } from '../../../shared/special-days'

// The Schedules tab (docs/schedules-plan.md §1, PR P.4): the library of
// schedules, to add, edit, copy and delete. All of that is the manager's; this
// page tells it which displays run which schedule (the Displays tab chooses),
// the custom layouts a step can show, whether a photo source is set up and
// which photo feeds are, the special days and scenes a date override can
// follow, and the time zone schedules run in.

useHead({ title: 'Schedules · Settings' })

const displays = ref<{ id: string, name: string, schedule: string | null }[]>([])
const layouts = ref<Pick<CustomLayout, 'id' | 'name'>[]>([])
/** Until the server has said, assume photos are available, so a photo step is not marked wrong for a moment. */
const photosConfigured = ref(true)
/** Null until the server has said, which leaves "Photos from" out rather than showing an empty one. */
const photoFeeds = ref<PhotoFeedChoice[] | null>(null)
const timeZone = ref<string | null>(null)
/** Null until read, so an override that follows one isn't marked as gone meanwhile. */
const specialDays = ref<SpecialDay[] | null>(null)
const scenes = ref<Pick<SpecialDayScene, 'id' | 'name'>[] | null>(null)

onMounted(() => {
  // Each read stands alone: one that fails leaves its part out, and the manager reports an unreachable server itself.
  void $fetch<PreferencesStatus>('/api/settings/preferences').then((status) => {
    displays.value = status.displays.map(display => ({ id: display.id, name: display.name, schedule: display.values.schedule }))
  }).catch(() => {})
  void $fetch<CustomLayout[]>('/api/layouts').then((list) => {
    layouts.value = list.map(layout => ({ id: layout.id, name: layout.name }))
  }).catch(() => {})
  void $fetch<DisplaySettings[]>('/api/displays').then((all) => {
    photosConfigured.value = all.some(display => display.photo_sources.length > 0)
    timeZone.value = all[0]?.timezone ?? null
  }).catch(() => {})
  void $fetch<PhotosSettingsStatus>('/api/settings/photos').then((status) => {
    photoFeeds.value = status.configured ? status.feeds : []
  }).catch(() => {})
  void $fetch<SpecialDay[]>('/api/special-days').then((list) => {
    specialDays.value = list
  }).catch(() => {})
  void $fetch<SpecialDayScene[]>('/api/special-day-scenes').then((list) => {
    scenes.value = list.map(scene => ({ id: scene.id, name: scene.name }))
  }).catch(() => {})
})
</script>

<template>
  <div class="schedules-page" data-testid="schedules-page">
    <p class="intro">
      A schedule puts layouts on the wall at set times: a playlist of layouts that take turns, or the screen off. Choose which schedule a display runs on the Displays tab.
    </p>
    <SchedulesManager :displays="displays" :layouts="layouts" :photos-configured="photosConfigured" :photo-feeds="photoFeeds" :special-days="specialDays" :scenes="scenes" :time-zone="timeZone" />
  </div>
</template>

<style scoped>
.schedules-page {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.intro {
  margin: 0;
  color: var(--muted);
  font-size: 17px;
  font-weight: 500;
}
</style>
