<script setup lang="ts">
import type { PiSnapshotAnswer } from '../../../shared/piSettings'
import type { PiMaskPoint, PiMaskPolygon } from '~/utils/piMask'
import { PI_MASK_MAX_POINTS, PI_MASK_MIN_POINTS, piMaskCanAdd, piMaskFraction, piMaskSvgPoints } from '~/utils/piMask'

// The camera's motion mask (issue 219): areas the motion detector ignores,
// drawn over one snapshot from the camera. The picture is asked for only when
// someone presses the button, is held in this page's memory while it is open
// and is never saved: closing or leaving the page forgets it. Without a
// picture the areas still show, on a plain frame, so they can be removed.

const props = defineProps<{
  displayId: string
  pin: ReturnType<typeof usePinRequest>
  modelValue: PiMaskPolygon[]
  disabled: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [mask: PiMaskPolygon[]] }>()

const take = useSettingsWrite<PiSnapshotAnswer>(props.pin)
const picture = ref<{ src: string, width: number, height: number } | null>(null)
const refused = ref<string | null>(null)
// The area being drawn: its points so far, not yet in the mask.
const drawing = ref<PiMaskPoint[] | null>(null)

// A plain 16:9 frame until there is a picture: the mask is in fractions, so it fits any.
const width = computed(() => picture.value?.width ?? 480)
const height = computed(() => picture.value?.height ?? 270)

async function takeSnapshot() {
  refused.value = null
  await take.run(
    headers => $fetch<PiSnapshotAnswer>(`/api/settings/displays/${encodeURIComponent(props.displayId)}/pi/snapshot`, { method: 'POST', headers }),
    (answer) => {
      if (answer.ok) picture.value = { src: `data:image/jpeg;base64,${answer.jpeg}`, width: answer.width, height: answer.height }
      else refused.value = `The camera didn't take a picture: ${answer.error}.`
    },
    '',
  )
}

function forgetPicture() {
  picture.value = null
}

function startArea() {
  if (piMaskCanAdd(props.modelValue)) drawing.value = []
}

function addPoint(event: MouseEvent) {
  if (!drawing.value || props.disabled) return
  if (drawing.value.length >= PI_MASK_MAX_POINTS) return
  const box = (event.currentTarget as SVGSVGElement).getBoundingClientRect()
  if (box.width === 0 || box.height === 0) return
  const point: PiMaskPoint = [piMaskFraction((event.clientX - box.left) / box.width), piMaskFraction((event.clientY - box.top) / box.height)]
  drawing.value = [...drawing.value, point]
}

function undoPoint() {
  if (drawing.value) drawing.value = drawing.value.slice(0, -1)
}

function finishArea() {
  if (!drawing.value || drawing.value.length < PI_MASK_MIN_POINTS) return
  emit('update:modelValue', [...props.modelValue, drawing.value])
  drawing.value = null
}

function cancelArea() {
  drawing.value = null
}

function removeArea(index: number) {
  emit('update:modelValue', props.modelValue.filter((_, at) => at !== index))
}

// A save or a discard from outside ends any drawing.
watch(() => props.disabled, (now) => {
  if (now) drawing.value = null
})
</script>

<template>
  <div class="mask" data-testid="pi-mask">
    <div class="buttons">
      <SettingsPillButton :disabled="take.saving.value" data-testid="pi-mask-snapshot" @click="takeSnapshot">
        {{ take.saving.value ? 'Taking a picture…' : picture ? 'Take another picture' : 'Take a picture to draw on' }}
      </SettingsPillButton>
      <SettingsPillButton v-if="picture" data-testid="pi-mask-forget" @click="forgetPicture">
        Hide the picture
      </SettingsPillButton>
    </div>
    <SettingsNotice v-if="refused" tone="error" data-testid="pi-mask-refused">
      {{ refused }}
    </SettingsNotice>
    <SettingsNotice v-if="take.outcome.value && take.outcome.value.text" :tone="take.outcome.value.tone" data-testid="pi-mask-outcome">
      {{ take.outcome.value.text }}
    </SettingsNotice>

    <svg
      class="frame"
      :class="{ drawing: drawing !== null }"
      :viewBox="`0 0 ${width} ${height}`"
      role="img"
      :aria-label="`The camera's view with ${modelValue.length} ignored ${modelValue.length === 1 ? 'area' : 'areas'}`"
      data-testid="pi-mask-frame"
      @click="addPoint"
    >
      <image v-if="picture" :href="picture.src" x="0" y="0" :width="width" :height="height" data-testid="pi-mask-picture" />
      <rect v-else x="0" y="0" :width="width" :height="height" class="blank" />
      <polygon
        v-for="(polygon, index) in modelValue"
        :key="index"
        class="area"
        :points="piMaskSvgPoints(polygon, width, height)"
        :data-testid="`pi-mask-area-${index}`"
      />
      <template v-if="drawing">
        <polyline v-if="drawing.length > 1" class="draft" :points="piMaskSvgPoints(drawing, width, height)" />
        <circle v-for="(point, index) in drawing" :key="index" class="dot" :cx="point[0] * width" :cy="point[1] * height" r="4" />
      </template>
    </svg>

    <div v-if="drawing" class="buttons" data-testid="pi-mask-drawing">
      <span class="hint">Click round the area to ignore. {{ drawing.length }} {{ drawing.length === 1 ? 'point' : 'points' }} so far.</span>
      <SettingsPillButton :disabled="drawing.length < PI_MASK_MIN_POINTS" data-testid="pi-mask-finish" @click="finishArea">
        Finish the area
      </SettingsPillButton>
      <SettingsPillButton :disabled="drawing.length === 0" data-testid="pi-mask-undo" @click="undoPoint">
        Undo the last point
      </SettingsPillButton>
      <SettingsPillButton data-testid="pi-mask-cancel" @click="cancelArea">
        Cancel
      </SettingsPillButton>
    </div>
    <div v-else class="buttons">
      <SettingsPillButton :disabled="disabled || !piMaskCanAdd(modelValue)" data-testid="pi-mask-add" @click="startArea">
        Add an area to ignore
      </SettingsPillButton>
    </div>

    <ul v-if="modelValue.length > 0" class="areas" data-testid="pi-mask-areas">
      <li v-for="(polygon, index) in modelValue" :key="index">
        Area {{ index + 1 }} ({{ polygon.length }} points)
        <SettingsPillButton :disabled="disabled || drawing !== null" :data-testid="`pi-mask-remove-${index}`" @click="removeArea(index)">
          Remove
        </SettingsPillButton>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.mask {
  display: grid;
  gap: 8px;
  justify-items: start;
  width: 100%;
}

.buttons {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.frame {
  display: block;
  width: 100%;
  max-width: 480px;
  height: auto;
  border-radius: 12px;
  overflow: hidden;
}

.frame.drawing {
  cursor: crosshair;
}

.blank {
  fill: var(--line);
}

.area {
  fill: rgb(220 40 40 / 35%);
  stroke: rgb(220 40 40);
  stroke-width: 2;
}

.draft {
  fill: none;
  stroke: rgb(255 200 0);
  stroke-width: 2;
  stroke-dasharray: 6 4;
}

.dot {
  fill: rgb(255 200 0);
}

.hint {
  font-size: 14px;
}

.areas {
  display: grid;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.areas li {
  display: flex;
  align-items: center;
  gap: 12px;
}
</style>
