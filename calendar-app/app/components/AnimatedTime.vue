<script setup lang="ts">
import type { TimeAnimation } from '../../shared/layouts'
import { colonLit, untilNextSecond } from '~/utils/timeAnimation'

// A time such as `09:41` whose digits can be animated as they change, and whose
// colon can blink, on for one second and off for the next. With neither it is
// the plain text and nothing else, so a clock that asks for no animation is
// drawn exactly as it was before there were any. The type, its size and its
// colour are the parent's; `flip` draws its cards in `--flip-card` and
// `--flip-hinge`, which the parent sets too.
//
// `still` stops all of it: digits change at once and the colon stays lit.
const props = defineProps<{
  time: string
  animation: TimeAnimation
  blink?: boolean
  still?: boolean
}>()

const plain = computed(() => props.animation === 'none' && !props.blink)
const blinking = computed(() => props.blink === true && !props.still)

// The colon keeps its own time, set again at every second, rather than following the page's clock: that ticks by an interval, which drifts, and now and then skips a second.
const lit = ref(true)
let timer: ReturnType<typeof setTimeout> | undefined
function tick() {
  const now = Date.now()
  lit.value = colonLit(now)
  timer = setTimeout(tick, untilNextSecond(now))
}
watch(blinking, (on) => {
  clearTimeout(timer)
  lit.value = true
  if (on && import.meta.client) tick()
}, { immediate: true })
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <template v-if="plain">{{ time }}</template>
  <span v-else class="animated-time" role="img" :aria-label="time">
    <template v-for="(character, index) in time" :key="index">
      <span v-if="character === ':'" class="colon" :class="{ unlit: !lit }" data-testid="clock-colon">:</span>
      <AnimatedDigit v-else :digit="character" :animation="animation" :still="still" />
    </template>
  </span>
</template>

<style scoped>
.animated-time {
  display: inline-flex;
  align-items: center;
}

/* Hidden rather than taken away, so the digits stay where they are. */
.colon.unlit {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .colon.unlit {
    opacity: 1;
  }
}
</style>
