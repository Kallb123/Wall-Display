<script setup lang="ts">
import type { SpecialDayPerson } from '../../../shared/special-days'

// The person a special day is linked to (PR S.5): in Soft style a badge, a
// circle in their colour with their initial, as an event's badge is; in Classic
// a small dot in their colour. It is as big as `size` says (the badge's
// diameter, the dot's width), which can be in em to follow a greeting's size.
withDefaults(defineProps<{
  person: SpecialDayPerson
  variant: 'badge' | 'dot'
  size?: string
  /** Set after a greeting's text: a gap before it. */
  inline?: boolean
}>(), { size: '40px', inline: false })
</script>

<template>
  <span
    class="special-person"
    :class="[variant, { inline }]"
    :style="{ '--person-size': size, 'background': person.colour }"
    :title="person.name"
    data-testid="special-person"
    :data-person="person.id"
    :data-variant="variant"
  ><span v-if="variant === 'badge'" class="initial">{{ person.initial }}</span></span>
</template>

<style scoped>
.special-person {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: var(--person-size);
  height: var(--person-size);
  border-radius: 50%;
  vertical-align: middle;
}

.special-person.inline {
  margin-left: 0.25em;
}

.special-person.badge {
  color: var(--color-neutral-900);
  font-family: var(--font-body, inherit);
  font-weight: 700;
  line-height: 1;
}

.initial {
  font-size: calc(var(--person-size) * 0.475);
}
</style>
