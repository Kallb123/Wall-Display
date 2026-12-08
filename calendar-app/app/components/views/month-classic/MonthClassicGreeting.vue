<script setup lang="ts">
import { greetingSize } from '~/utils/specialDays'
import type { SpecialDayPerson } from '../../../../shared/special-days'
import SpecialPerson from '../SpecialPerson.vue'

// A takeover's greeting in the Classic month (architecture §4.6a, mock 5c):
// the heading font at 56px in the palette's accent, above the weather card, or
// in a header row when the pane has no sidebar. A long greeting is set smaller
// (`greetingSize`) so that it cannot push the day list off the column. A parent
// can place it with a class of its own, which falls through to the root.
defineProps<{
  greeting: string
  /** The person the day is linked to: their dot follows the greeting. */
  person?: SpecialDayPerson | null
}>()
</script>

<template>
  <div class="greeting" data-testid="greeting" :style="{ fontSize: `${greetingSize(greeting)}px` }">
    {{ greeting }}
    <SpecialPerson v-if="person" :person="person" variant='dot' size="0.28em" inline />
  </div>
</template>

<style scoped>
/* Pulled down into the gap a little: the heading font's line box leaves room under the text. */
.greeting {
  margin-bottom: -4px;
  padding-left: 8px;
  color: var(--accent);
  font-family: var(--font-display);
  line-height: 1.05;
  overflow-wrap: anywhere;
  text-wrap: balance;
}
</style>
