<script setup lang="ts">
import type { Casing } from '../../../shared/casing'
import '~/assets/special-days-form.css'

// Picks how event titles are written on the wall, for an event style, a
// calendar and a calendar's rule. Each choice is written the way it writes.

defineProps<{
  /** The id of the element that names the picker. */
  labelledby: string
  /** What leaving the casing unset is called. */
  noneLabel: string
}>()

/** Empty for none set. */
const casing = defineModel<Casing | ''>({ required: true })

const name = useId()
const LABELS: Record<Casing, string> = { lowercase: 'all lowercase', uppercase: 'ALL UPPERCASE', title: 'Capitals for the Important Words' }
</script>

<template>
  <div class="sd-pills" role="radiogroup" :aria-labelledby="labelledby">
    <label class="sd-pill">
      <input type="radio" :name="name" value="" :checked="casing === ''" data-testid="casing-none" @change="casing = ''">
      <span class="face">{{ noneLabel }}</span>
    </label>
    <label v-for="(label, value) in LABELS" :key="value" class="sd-pill">
      <input type="radio" :name="name" :value="value" :checked="casing === value" :data-testid="`casing-${value}`" @change="casing = value">
      <span class="face">{{ label }}</span>
    </label>
  </div>
</template>
