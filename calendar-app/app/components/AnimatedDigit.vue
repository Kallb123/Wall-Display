<script setup lang="ts">
import type { TimeAnimation } from '../../shared/layouts'
import { TIME_ANIMATION_MS, rollDigits } from '~/utils/timeAnimation'

// One digit of the animated clock (`AnimatedTime.vue`). At rest it is just the
// digit, on a card for `flip`. When the digit changes, the layers of the change
// are drawn over the box for as long as it takes and then taken away, so
// nothing is left for the browser to composite between one minute and the next.
// Only `transform` and `opacity` are animated.
//
// The digit in the normal flow is always the new one, hidden while the layers
// stand in for it, so the box never changes size or baseline.
const props = defineProps<{
  digit: string
  animation: TimeAnimation
  /** Change at once, with no animation: the screen is off, or less motion is wanted. */
  still?: boolean
}>()

/** The change under way, or null at rest. `turn` gives each its own elements, so one that interrupts another starts from the beginning. */
const change = ref<{ from: string, to: string, turn: number } | null>(null)
let turns = 0
let timer: ReturnType<typeof setTimeout> | undefined

const duration = computed(() => TIME_ANIMATION_MS[props.animation])
const wheel = computed(() => change.value ? rollDigits(change.value.from, change.value.to) : [])

function rest() {
  clearTimeout(timer)
  change.value = null
}

watch(() => props.digit, (to, from) => {
  rest()
  if (props.still || duration.value === 0) return
  change.value = { from, to, turn: ++turns }
  timer = setTimeout(rest, duration.value)
})
watch(() => [props.still, props.animation], rest)
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <span class="digit" :class="[`is-${animation}`, { changing: change }]" :style="change ? { '--change': `${duration}ms` } : undefined" :data-changing="change ? 'true' : undefined">
    <span class="now">{{ digit }}</span>
    <span v-if="change" :key="change.turn" class="layers" aria-hidden="true">
      <template v-if="animation === 'flip'">
        <span class="half upper">{{ change.to }}</span>
        <span class="half lower">{{ change.from }}</span>
        <span class="half upper falling">{{ change.from }}</span>
        <span class="half lower landing">{{ change.to }}</span>
      </template>
      <span v-else-if="animation === 'roll'" class="wheel" :style="{ '--steps': wheel.length - 1 }">
        <span v-for="(value, step) in wheel" :key="step">{{ value }}</span>
      </span>
      <template v-else>
        <span class="old">{{ change.from }}</span>
        <span class="new">{{ change.to }}</span>
      </template>
    </span>
  </span>
</template>

<style scoped>
.digit {
  position: relative;
  display: inline-block;
}

.changing .now {
  visibility: hidden;
}

.layers,
.layers > span {
  position: absolute;
  inset: 0;
}

.old,
.new {
  animation: var(--change) ease-in-out both;
}

/* Fade: the old digit melts into the new one. */
.is-fade .old {
  animation-name: digit-fade-out;
}

.is-fade .new {
  animation-name: digit-fade-in;
}

@keyframes digit-fade-out {
  to {
    opacity: 0;
  }
}

@keyframes digit-fade-in {
  from {
    opacity: 0;
  }
}

/* Slide and roll move digits through the box, which cuts them off above and below but leaves their shadow at the sides. */
.is-slide .layers,
.is-roll .layers {
  clip-path: inset(0 -0.2em);
}

/* Slide: the new digit pushes the old one up and out. */
.is-slide .old {
  animation-name: digit-slide-out;
}

.is-slide .new {
  animation-name: digit-slide-in;
}

@keyframes digit-slide-out {
  to {
    opacity: 0;
    transform: translateY(-100%);
  }
}

@keyframes digit-slide-in {
  from {
    opacity: 0;
    transform: translateY(100%);
  }
}

/* Roll: a wheel of digits spins a whole turn and settles on the new one. Each digit is as tall as the box, so a step is one box. */
.wheel {
  animation: digit-roll var(--change) cubic-bezier(0.3, 0, 0.15, 1) both;
}

.wheel > span {
  display: block;
  height: 100%;
}

@keyframes digit-roll {
  to {
    transform: translateY(calc(var(--steps) * -100%));
  }
}

/* Flip: a split-flap board. Each digit is on a card of its own, opaque so that a falling flap hides what is behind it, with a hinge across the middle. */
.is-flip {
  padding: 0.07em 0.05em;
  margin: 0 0.02em;
  border-radius: 0.1em;
  background: var(--flip-card);
  text-shadow: none;
}

.is-flip::after {
  position: absolute;
  z-index: 1;
  top: calc(50% - 0.01em);
  right: 0;
  left: 0;
  height: 0.02em;
  background: var(--flip-hinge);
  content: '';
}

.half {
  box-sizing: border-box;
  padding: inherit;
  border-radius: 0.1em;
  background: var(--flip-card);
}

.is-flip .layers {
  padding: inherit;
}

.upper {
  clip-path: inset(0 0 50%);
}

.lower {
  clip-path: inset(50% 0 0);
}

/* Each flap has a perspective of its own rather than sharing one 3D space, so they are painted in the order they are written and never sorted by depth. The old top half falls to the hinge, then the new bottom half falls from it. */
.falling {
  animation: digit-flip-fall calc(var(--change) / 2) ease-in both;
}

.landing {
  animation: digit-flip-land calc(var(--change) / 2) calc(var(--change) / 2) ease-out both;
}

@keyframes digit-flip-fall {
  from {
    transform: perspective(4em) rotateX(0deg);
  }

  to {
    transform: perspective(4em) rotateX(-90deg);
  }
}

@keyframes digit-flip-land {
  from {
    transform: perspective(4em) rotateX(90deg);
  }

  to {
    transform: perspective(4em) rotateX(0deg);
  }
}
</style>
