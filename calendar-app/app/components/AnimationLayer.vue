<script setup lang="ts">
import type { FullScreenAnimation } from '../../shared/animations'
import { animationScene } from '~/utils/animationScenes'

// One of the library's full-screen animations over the whole stage, for as long
// as it is mounted (the page decides when that is). It is one canvas at half
// the stage's size, drawn at most 30 times a second: a wall that plays it all
// day is a Raspberry Pi, and soft little shapes look the same at that size.
// Nothing is drawn when the device asks for reduced motion.
const props = defineProps<{
  animation: FullScreenAnimation
  /** The stage's size, in its own pixels. */
  width: number
  height: number
}>()

const RESOLUTION = 0.5
/** A little under 1/30 s, so a 60 Hz screen draws every second frame and not every third. */
const FRAME_MS = 30

const canvas = useTemplateRef<HTMLCanvasElement>('canvas')
let frame = 0
let reduced: MediaQueryList | undefined

function play() {
  cancelAnimationFrame(frame)
  const context = canvas.value?.getContext('2d')
  if (!context) return
  const clear = () => {
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.clearRect(0, 0, context.canvas.width, context.canvas.height)
  }
  if (reduced?.matches) {
    clear()
    return
  }
  const scene = animationScene(props.animation, props.width, props.height)
  let started: number | null = null
  let drawn = -Infinity
  const step = (now: number) => {
    frame = requestAnimationFrame(step)
    if (now - drawn < FRAME_MS) return
    drawn = now
    started ??= now
    clear()
    context.setTransform(RESOLUTION, 0, 0, RESOLUTION, 0, 0)
    scene(context, (now - started) / 1000)
  }
  frame = requestAnimationFrame(step)
}

onMounted(() => {
  reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  reduced.addEventListener('change', play)
  play()
})
// After the canvas has its new size, which clears it.
watch(() => [props.animation, props.width, props.height], play, { flush: 'post' })
onBeforeUnmount(() => {
  cancelAnimationFrame(frame)
  reduced?.removeEventListener('change', play)
})
</script>

<template>
  <canvas
    ref="canvas"
    class="animation"
    :width="width * RESOLUTION"
    :height="height * RESOLUTION"
    aria-hidden="true"
    data-testid="animation"
    :data-animation="animation"
  />
</template>

<style scoped>
.animation {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
</style>
