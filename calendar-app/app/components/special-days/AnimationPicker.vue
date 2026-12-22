<script setup lang="ts">
import type { SpecialDayAnimation } from '../../../shared/special-days'
import { ANIMATION_OPTIONS } from '~/utils/specialDayEditor'
import '~/assets/special-days-form.css'

// The animation a takeover plays over the wall, as pills: None, or one of the library's.
defineProps<{
  /** The radio group's name, one per form. */
  name: string
}>()

const model = defineModel<SpecialDayAnimation>({ required: true })
</script>

<template>
  <div class="sd-pills" role="radiogroup" aria-label="Animation">
    <label v-for="option in ANIMATION_OPTIONS" :key="option.value" class="sd-pill">
      <input v-model="model" type="radio" :name="name" :value="option.value" :data-testid="`animation-${option.value}`">
      <span class="face">{{ option.label }}</span>
    </label>
  </div>
</template>
