<script setup lang="ts">
import { ChevronDown, Trash2 } from 'lucide-vue-next'
import { CAMERA_KINDS } from '../../../shared/display'
import type { CameraSettings, HomeAssistantFeatureSettings } from '../../../shared/settings'
import { sameJson } from '../../../shared/same-json'
import { cameraKindLabel } from '~/utils/settings'
import { slugFromName } from '~/utils/people'
import { cameraBody, cameraCreateBody, cameraDraftFrom } from '~/utils/setupEditors'
import '~/assets/special-days-form.css'
import '~/assets/setup-editors.css'

// One camera on the Home Assistant tab (issue 207), to add or to edit: its name, the
// address of a feed the wall's browser loads (such as go2rtc's), and how to
// show it. The address is write-only, as it may hold a token: an edit leaves
// it blank to keep the saved one. The id is chosen when it is added.

const props = defineProps<{
  camera: CameraSettings | null
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{
  saved: [settings: HomeAssistantFeatureSettings, note?: string]
  cancel: []
}>()

const write = useSettingsWrite<HomeAssistantFeatureSettings>(props.pin)
const removal = useSettingsWrite<HomeAssistantFeatureSettings>(props.pin)
const draft = ref(cameraDraftFrom(props.camera))
const id = ref('')
const idEdited = ref(false)
const confirmRemove = ref(false)
const ids = { name: useId(), id: useId(), url: useId(), kind: useId() }

const isNew = computed(() => props.camera === null)
const dirty = computed(() => props.camera ? !sameJson(cameraBody(draft.value), cameraBody(cameraDraftFrom(props.camera))) : true)
const errors = computed(() => write.fieldErrors.value)

function onName(event: Event) {
  draft.value = { ...draft.value, name: (event.target as HTMLInputElement).value }
  if (isNew.value && !idEdited.value) id.value = slugFromName(draft.value.name)
}

function onId(event: Event) {
  id.value = (event.target as HTMLInputElement).value
  idEdited.value = true
}

async function save() {
  if (props.camera) {
    const cameraId = props.camera.id
    await write.run(
      headers => $fetch<HomeAssistantFeatureSettings>(`/api/settings/cameras/${encodeURIComponent(cameraId)}`, { method: 'PUT', body: cameraBody(draft.value), headers }),
      (answer) => {
        emit('saved', answer)
        draft.value = cameraDraftFrom(answer.cameras.find(camera => camera.id === cameraId) ?? null)
      },
      'Saved. The walls can show it straight away.',
    )
  } else {
    const body = cameraCreateBody(id.value, draft.value)
    await write.run(
      headers => $fetch<HomeAssistantFeatureSettings>('/api/settings/cameras', { method: 'POST', body, headers }),
      answer => emit('saved', answer, `Added the camera ${body.name ?? body.id}.`),
      'Added.',
    )
  }
}

function discard() {
  draft.value = cameraDraftFrom(props.camera)
  write.clear()
}

async function remove() {
  confirmRemove.value = false
  if (!props.camera) return
  const { id: cameraId, name } = props.camera
  await removal.run(
    headers => $fetch<HomeAssistantFeatureSettings>(`/api/settings/cameras/${encodeURIComponent(cameraId)}`, { method: 'DELETE', headers }),
    answer => emit('saved', answer, `Removed the camera ${name ?? cameraId}.`),
    'Removed.',
  )
}
</script>

<template>
  <form class="se-form se-panel" :aria-label="camera ? `Camera ${camera.name ?? camera.id}` : 'Add camera'" novalidate data-testid="camera-form" @submit.prevent="save">
    <div class="se-grid">
      <div class="sd-field">
        <label :for="ids.name" class="sd-label">Name</label>
        <input :id="ids.name" class="sd-input" autocomplete="off" :value="draft.name" :placeholder="camera?.id" :aria-invalid="errors.name !== undefined" data-testid="camera-name" @input="onName">
        <p v-if="errors.name" class="sd-error" data-testid="field-error">
          Name {{ errors.name }}
        </p>
        <p v-else class="sd-hint">
          Left blank, the id.
        </p>
      </div>
      <div v-if="isNew" class="sd-field">
        <label :for="ids.id" class="sd-label">Id</label>
        <input :id="ids.id" class="sd-input se-mono" autocomplete="off" autocapitalize="none" spellcheck="false" :value="id" :aria-invalid="errors.id !== undefined" data-testid="camera-id" @input="onId">
        <p v-if="errors.id" class="sd-error" data-testid="field-error">
          Id {{ errors.id }}
        </p>
        <p v-else class="sd-hint">
          Triggers show the camera by its id. It can't be changed once the camera is added.
        </p>
      </div>
      <div class="sd-field">
        <label :for="ids.url" class="sd-label">Address</label>
        <input :id="ids.url" v-model="draft.url" class="sd-input se-mono" type="url" autocomplete="off" autocapitalize="none" spellcheck="false" :placeholder="camera ? 'Leave blank to keep the saved address' : 'http://go2rtc.local:1984/api/stream.mp4?src=door'" :aria-invalid="errors.url !== undefined" data-testid="camera-url">
        <p v-if="errors.url" class="sd-error" data-testid="field-error">
          Address {{ errors.url }}
        </p>
        <p v-else class="sd-hint">
          <template v-if="camera?.where">
            Saved: {{ camera.where }}.
          </template>
          The wall's browser loads it, so it must be one the wall can reach. It is never shown again.
        </p>
      </div>
      <div class="sd-field">
        <label :for="ids.kind" class="sd-label">Show it as</label>
        <span class="sd-select">
          <select :id="ids.kind" v-model="draft.kind" class="sd-input" data-testid="camera-kind">
            <option value="auto">Read from the address</option>
            <option v-for="kind in CAMERA_KINDS" :key="kind" :value="kind">{{ cameraKindLabel(kind) }}</option>
          </select>
          <AppIcon :icon="ChevronDown" :size="20" />
        </span>
        <p v-if="errors.kind" class="sd-error" data-testid="field-error">
          {{ errors.kind }}
        </p>
        <p v-else class="sd-hint">
          .mp4 or .webm is a video, .mjpeg or a picture an image, anything else a page.
        </p>
      </div>
    </div>

    <SettingsNotice v-for="text in [...write.problems.value, ...removal.problems.value]" :key="text" tone="error" data-testid="camera-problem">
      {{ text }}
    </SettingsNotice>
    <SettingsNotice v-if="write.outcome.value && !(isNew && write.outcome.value.tone === 'note')" :tone="write.outcome.value.tone" data-testid="camera-outcome">
      {{ write.outcome.value.text }}
    </SettingsNotice>

    <div class="se-foot">
      <template v-if="camera">
        <SettingsPreferenceActions class="se-grow" :dirty="dirty" :saving="write.saving.value" @save="save" @discard="discard" />
        <SettingsPillButton :disabled="write.saving.value || removal.saving.value" data-testid="camera-remove" @click="confirmRemove = true">
          <AppIcon :icon="Trash2" :size="18" />
          Remove
        </SettingsPillButton>
      </template>
      <template v-else>
        <SettingsPillButton variant="primary" type="submit" :disabled="write.saving.value" data-testid="camera-add-save">
          {{ write.saving.value ? 'Adding…' : 'Add' }}
        </SettingsPillButton>
        <SettingsPillButton :disabled="write.saving.value" data-testid="camera-add-cancel" @click="emit('cancel')">
          Cancel
        </SettingsPillButton>
      </template>
    </div>

    <SettingsConfirmDialog
      v-if="confirmRemove && camera"
      :title="`Remove the camera ${camera.name ?? camera.id}?`"
      message="The remote can no longer show it. A trigger that shows it must be changed first."
      confirm-label="Remove"
      tone="danger"
      @confirm="remove"
      @cancel="confirmRemove = false"
    />
  </form>
</template>
