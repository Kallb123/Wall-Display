<script setup lang="ts">
import { Plus, Trash2 } from 'lucide-vue-next'
import type { BehaviourSettings } from '../../../shared/settings'
import { sameJson } from '../../../shared/same-json'
import { curveBody, curveDraftFrom, nextCurvePoint } from '~/utils/setupEditors'
import '~/assets/special-days-form.css'
import '~/assets/setup-editors.css'

// The auto brightness curve on the Displays tab (issue 207): lux to brightness, at
// least two points, lux going up. Between points it is read on a log scale,
// and flat beyond the ends. A save applies from the next light reading.

const props = defineProps<{
  settings: BehaviourSettings
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [settings: BehaviourSettings] }>()

const write = useSettingsWrite<BehaviourSettings>(props.pin)
const draft = ref(curveDraftFrom(props.settings.brightness_curve))
watch(() => props.settings, (next) => {
  draft.value = curveDraftFrom(next.brightness_curve)
})

const dirty = computed(() => !sameJson(curveBody(draft.value), { curve: props.settings.brightness_curve }))
const pointError = (index: number, field: 'lux' | 'brightness') => write.fieldErrors.value[`curve[${index}].${field}`]

function add() {
  draft.value = [...draft.value, nextCurvePoint(draft.value)]
}

function remove(index: number) {
  draft.value = draft.value.filter((_, i) => i !== index)
}

async function save() {
  await write.run(
    headers => $fetch<BehaviourSettings>('/api/settings/brightness-curve', { method: 'PUT', body: curveBody(draft.value), headers }),
    answer => emit('saved', answer),
    'Saved. Auto brightness uses it from the next light reading.',
  )
}

function discard() {
  draft.value = curveDraftFrom(props.settings.brightness_curve)
  write.clear()
}
</script>

<template>
  <form class="se-form" aria-label="Brightness curve" novalidate data-testid="curve-form" @submit.prevent="save">
    <ol class="se-list">
      <li v-for="(point, index) in draft" :key="index" class="se-row point" data-testid="curve-point">
        <div class="sd-field">
          <label :for="`curve-lux-${index}`" class="sd-label">Lux</label>
          <input :id="`curve-lux-${index}`" v-model="point.lux" class="sd-input" type="number" inputmode="decimal" min="0" :aria-invalid="pointError(index, 'lux') !== undefined" data-testid="curve-lux">
          <p v-if="pointError(index, 'lux')" class="sd-error" data-testid="field-error">
            Lux {{ pointError(index, 'lux') }}
          </p>
        </div>
        <div class="sd-field">
          <label :for="`curve-brightness-${index}`" class="sd-label">Brightness %</label>
          <input :id="`curve-brightness-${index}`" v-model="point.brightness" class="sd-input" type="number" inputmode="numeric" min="0" max="100" :aria-invalid="pointError(index, 'brightness') !== undefined" data-testid="curve-brightness">
          <p v-if="pointError(index, 'brightness')" class="sd-error" data-testid="field-error">
            Brightness {{ pointError(index, 'brightness') }}
          </p>
        </div>
        <button type="button" class="se-icon-button" :aria-label="`Remove the point at ${point.lux} lux`" :disabled="draft.length <= 2" data-testid="curve-remove" @click="remove(index)">
          <AppIcon :icon="Trash2" :size="18" />
        </button>
      </li>
    </ol>
    <p v-if="write.fieldErrors.value.curve" class="sd-error" data-testid="field-error">
      The curve {{ write.fieldErrors.value.curve }}
    </p>
    <div>
      <SettingsPillButton data-testid="curve-add" @click="add">
        <AppIcon :icon="Plus" :size="18" />
        Add point
      </SettingsPillButton>
    </div>
    <SettingsNotice v-for="text in write.problems.value" :key="text" tone="error">
      {{ text }}
    </SettingsNotice>
    <SettingsNotice v-if="write.outcome.value" :tone="write.outcome.value.tone" data-testid="curve-outcome">
      {{ write.outcome.value.text }}
    </SettingsNotice>
    <SettingsPreferenceActions :dirty="dirty" :saving="write.saving.value" @save="save" @discard="discard" />
  </form>
</template>

<style scoped>
.point {
  padding: 8px 0;
}
</style>
