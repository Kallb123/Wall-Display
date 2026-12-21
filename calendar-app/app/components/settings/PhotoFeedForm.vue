<script setup lang="ts">
import { ChevronDown, Trash2 } from 'lucide-vue-next'
import type { PhotoFeedSettings, PhotoSourceSettings } from '../../../shared/settings'
import { sameJson } from '../../../shared/same-json'
import { slugFromName } from '~/utils/people'
import { FEED_SOURCE_LABELS, IMMICH_MODE_CHOICES, UNSPLASH_ORIENTATION_CHOICES, UNSPLASH_WHAT_CHOICES, photoFeedBody, photoFeedDraftFrom } from '~/utils/photoEditors'
import type { PhotoFeedSource } from '~/utils/photoEditors'
import '~/assets/special-days-form.css'
import '~/assets/setup-editors.css'

// One photo feed on the Photos tab (issue 207), to add or to edit: a named pool
// of photos from one source, which a layout, a schedule or a pool shows by its
// id. Immich and Unsplash feeds take the address and key from the source set
// up above, and what a feed leaves blank follows that source. The id is chosen
// when it is added.

const props = defineProps<{
  feed: PhotoFeedSettings | null
  settings: PhotoSourceSettings
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{
  saved: [settings: PhotoSourceSettings, note?: string]
  cancel: []
}>()

const write = useSettingsWrite<PhotoSourceSettings>(props.pin)
const removal = useSettingsWrite<PhotoSourceSettings>(props.pin)
const draft = ref(photoFeedDraftFrom(props.feed, props.settings.photos))
const id = ref('')
const idEdited = ref(false)
const confirmRemove = ref(false)
const ids = { name: useId(), id: useId(), source: useId(), mode: useId(), albums: useId(), what: useId(), value: useId(), orientation: useId(), count: useId(), path: useId(), videos: useId(), animations: useId() }

const isNew = computed(() => props.feed === null)
const dirty = computed(() => props.feed ? !sameJson(photoFeedBody(props.feed, draft.value), photoFeedBody(props.feed, photoFeedDraftFrom(props.feed))) : true)
const errors = computed(() => write.fieldErrors.value)
const sources = computed((): PhotoFeedSource[] => ['immich', 'unsplash', 'local'])
/** A field's error, wherever under the source's settings the server put it. */
const sourceError = (field: string) => errors.value[`${draft.value.source}.${field}`] ?? errors.value[`${draft.value.source}`]
const whatError = computed(() => errors.value['unsplash.query'] ?? errors.value['unsplash.collections'] ?? errors.value['unsplash.topics'])
const noBlock = computed(() => draft.value.source !== 'local' && !props.settings.photos?.[draft.value.source])

function onName(event: Event) {
  draft.value = { ...draft.value, name: (event.target as HTMLInputElement).value }
  if (isNew.value && !idEdited.value) id.value = slugFromName(draft.value.name)
}

function onId(event: Event) {
  id.value = (event.target as HTMLInputElement).value
  idEdited.value = true
}

async function save() {
  const body = photoFeedBody(props.feed, draft.value)
  if (props.feed) {
    const feedId = props.feed.id
    await write.run(
      headers => $fetch<PhotoSourceSettings>(`/api/settings/photos/feeds/${encodeURIComponent(feedId)}`, { method: 'PUT', body, headers }),
      (answer) => {
        emit('saved', answer)
        draft.value = photoFeedDraftFrom(answer.photos?.feeds.find(feed => feed.id === feedId) ?? null, answer.photos)
      },
      'Saved. The feed is listed again.',
    )
  } else {
    await write.run(
      headers => $fetch<PhotoSourceSettings>('/api/settings/photos/feeds', { method: 'POST', body: { id: id.value, ...body }, headers }),
      answer => emit('saved', answer, `Added the feed ${body.name ?? id.value}.`),
      'Added.',
    )
  }
}

function discard() {
  draft.value = photoFeedDraftFrom(props.feed, props.settings.photos)
  write.clear()
}

async function remove() {
  confirmRemove.value = false
  if (!props.feed) return
  const { id: feedId, name } = props.feed
  await removal.run(
    headers => $fetch<PhotoSourceSettings>(`/api/settings/photos/feeds/${encodeURIComponent(feedId)}`, { method: 'DELETE', headers }),
    answer => emit('saved', answer, `Removed the feed ${name ?? feedId}.`),
    'Removed.',
  )
}
</script>

<template>
  <form class="se-form se-panel" :aria-label="feed ? `Feed ${feed.name ?? feed.id}` : 'Add feed'" novalidate data-testid="feed-form" @submit.prevent="save">
    <div class="se-grid">
      <div class="sd-field">
        <label :for="ids.name" class="sd-label">Name</label>
        <input :id="ids.name" class="sd-input" autocomplete="off" :value="draft.name" :placeholder="feed?.id" :aria-invalid="errors.name !== undefined" data-testid="feed-name" @input="onName">
        <p v-if="errors.name" class="sd-error" data-testid="field-error">
          Name {{ errors.name }}
        </p>
        <p v-else class="sd-hint">
          What the pickers call it. Left blank, the id.
        </p>
      </div>
      <div v-if="isNew" class="sd-field">
        <label :for="ids.id" class="sd-label">Id</label>
        <input :id="ids.id" class="sd-input se-mono" autocomplete="off" autocapitalize="none" spellcheck="false" :value="id" :aria-invalid="errors.id !== undefined" data-testid="feed-id" @input="onId">
        <p v-if="errors.id" class="sd-error" data-testid="field-error">
          Id {{ errors.id }}
        </p>
        <p v-else class="sd-hint">
          Layouts and schedules show the feed by its id. It can't be changed once the feed is added.
        </p>
      </div>
      <div class="sd-field">
        <label :for="ids.source" class="sd-label">Photos from</label>
        <span class="sd-select">
          <select :id="ids.source" v-model="draft.source" class="sd-input" data-testid="feed-source">
            <option v-for="source in sources" :key="source" :value="source">{{ FEED_SOURCE_LABELS[source] }}</option>
          </select>
          <AppIcon :icon="ChevronDown" :size="20" />
        </span>
        <p v-if="noBlock" class="sd-hint" data-testid="feed-needs-source">
          Set up {{ FEED_SOURCE_LABELS[draft.source] }} above first: the feed uses its address and key.
        </p>
      </div>

      <template v-if="draft.source === 'immich'">
        <div class="sd-field">
          <label :for="ids.mode" class="sd-label">Shows</label>
          <span class="sd-select">
            <select :id="ids.mode" v-model="draft.immichMode" class="sd-input" data-testid="feed-immich-mode">
              <option v-for="choice in IMMICH_MODE_CHOICES" :key="choice.value" :value="choice.value">{{ choice.value === '' ? 'As the Immich source, or albums if any are listed' : choice.label }}</option>
            </select>
            <AppIcon :icon="ChevronDown" :size="20" />
          </span>
        </div>
        <div class="sd-field">
          <label :for="ids.albums" class="sd-label">Album ids</label>
          <input :id="ids.albums" v-model="draft.albumIds" class="sd-input se-mono" autocomplete="off" autocapitalize="none" spellcheck="false" :aria-invalid="sourceError('album_ids') !== undefined" data-testid="feed-albums">
          <p v-if="sourceError('album_ids')" class="sd-error" data-testid="field-error">
            {{ sourceError('album_ids') }}
          </p>
          <p v-else class="sd-hint">
            Separated by commas. Blank, the Immich source's.
          </p>
        </div>
      </template>

      <template v-else-if="draft.source === 'unsplash'">
        <div class="sd-field">
          <label :for="ids.what" class="sd-label">Shows</label>
          <span class="sd-select">
            <select :id="ids.what" v-model="draft.unsplashWhat" class="sd-input" data-testid="feed-unsplash-what">
              <option v-for="choice in UNSPLASH_WHAT_CHOICES" :key="choice.value" :value="choice.value">{{ choice.value === 'default' ? 'As the Unsplash source' : choice.label }}</option>
            </select>
            <AppIcon :icon="ChevronDown" :size="20" />
          </span>
        </div>
        <div v-if="draft.unsplashWhat !== 'default'" class="sd-field">
          <label :for="ids.value" class="sd-label">{{ draft.unsplashWhat === 'query' ? 'Search for' : draft.unsplashWhat === 'collections' ? 'Collection ids' : 'Topics' }}</label>
          <input v-if="draft.unsplashWhat === 'query'" :id="ids.value" v-model="draft.query" class="sd-input" autocomplete="off" :aria-invalid="whatError !== undefined" data-testid="feed-unsplash-value">
          <input v-else-if="draft.unsplashWhat === 'collections'" :id="ids.value" v-model="draft.collections" class="sd-input se-mono" autocomplete="off" autocapitalize="none" spellcheck="false" :aria-invalid="whatError !== undefined" data-testid="feed-unsplash-value">
          <input v-else :id="ids.value" v-model="draft.topics" class="sd-input se-mono" autocomplete="off" autocapitalize="none" spellcheck="false" :aria-invalid="whatError !== undefined" data-testid="feed-unsplash-value">
          <p v-if="whatError" class="sd-error" data-testid="field-error">
            {{ whatError }}
          </p>
        </div>
        <div class="sd-field">
          <label :for="ids.orientation" class="sd-label">Shape</label>
          <span class="sd-select">
            <select :id="ids.orientation" v-model="draft.orientation" class="sd-input" data-testid="feed-unsplash-orientation">
              <option v-for="choice in UNSPLASH_ORIENTATION_CHOICES" :key="choice.value" :value="choice.value">{{ choice.value === '' ? 'As the Unsplash source' : choice.label }}</option>
            </select>
            <AppIcon :icon="ChevronDown" :size="20" />
          </span>
        </div>
        <div class="sd-field">
          <label :for="ids.count" class="sd-label">Photos in the pool</label>
          <input :id="ids.count" v-model="draft.count" class="sd-input" type="number" inputmode="numeric" min="1" max="300" placeholder="As the source" :aria-invalid="sourceError('count') !== undefined" data-testid="feed-unsplash-count">
          <p v-if="sourceError('count')" class="sd-error" data-testid="field-error">
            {{ sourceError('count') }}
          </p>
        </div>
      </template>

      <div v-else class="sd-field">
        <label :for="ids.path" class="sd-label">Folder</label>
        <input :id="ids.path" v-model="draft.path" class="sd-input se-mono" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="/photos/holidays" :aria-invalid="sourceError('path') !== undefined" data-testid="feed-path">
        <p v-if="sourceError('path')" class="sd-error" data-testid="field-error">
          Folder {{ sourceError('path') }}
        </p>
      </div>

      <template v-if="draft.source !== 'unsplash'">
        <div class="sd-field">
          <label :for="ids.videos" class="sd-label">Videos</label>
          <span class="sd-select">
            <select :id="ids.videos" v-model="draft.videos" class="sd-input" data-testid="feed-videos">
              <option value="">As the source</option>
              <option value="on">Shown</option>
              <option value="off">Left out</option>
            </select>
            <AppIcon :icon="ChevronDown" :size="20" />
          </span>
        </div>
        <div class="sd-field">
          <label :for="ids.animations" class="sd-label">Animations</label>
          <span class="sd-select">
            <select :id="ids.animations" v-model="draft.animations" class="sd-input" data-testid="feed-animations">
              <option value="">As the source</option>
              <option value="on">Played</option>
              <option value="off">Shown still</option>
            </select>
            <AppIcon :icon="ChevronDown" :size="20" />
          </span>
        </div>
      </template>
    </div>

    <SettingsNotice v-for="text in [...write.problems.value, ...removal.problems.value]" :key="text" tone="error" data-testid="feed-problem">
      {{ text }}
    </SettingsNotice>
    <SettingsNotice v-if="write.outcome.value && !(isNew && write.outcome.value.tone === 'note')" :tone="write.outcome.value.tone" data-testid="feed-outcome">
      {{ write.outcome.value.text }}
    </SettingsNotice>

    <div class="se-foot">
      <template v-if="feed">
        <SettingsPreferenceActions class="se-grow" :dirty="dirty" :saving="write.saving.value" @save="save" @discard="discard" />
        <SettingsPillButton :disabled="write.saving.value || removal.saving.value" data-testid="feed-remove" @click="confirmRemove = true">
          <AppIcon :icon="Trash2" :size="18" />
          Remove
        </SettingsPillButton>
      </template>
      <template v-else>
        <SettingsPillButton variant="primary" type="submit" :disabled="write.saving.value" data-testid="feed-add-save">
          {{ write.saving.value ? 'Adding…' : 'Add' }}
        </SettingsPillButton>
        <SettingsPillButton :disabled="write.saving.value" data-testid="feed-add-cancel" @click="emit('cancel')">
          Cancel
        </SettingsPillButton>
      </template>
    </div>

    <SettingsConfirmDialog
      v-if="confirmRemove && feed"
      :title="`Remove the feed ${feed.name ?? feed.id}?`"
      message="Layouts, schedules and pools that show it must be changed first."
      confirm-label="Remove"
      tone="danger"
      @confirm="remove"
      @cancel="confirmRemove = false"
    />
  </form>
</template>
