<script setup lang="ts">
import { ClipboardPaste, Copy, Sparkles } from 'lucide-vue-next'
import type { z } from 'zod'
import type { ConfigKind } from '../../../shared/config-kinds'
import { sameJson } from '../../../shared/same-json'
import { CODE_FORMATS, CODE_FORMAT_LABELS, configAiPrompt, configCodeIssues, formatConfigCode, readConfigCode, schemaWithKeys } from '~/utils/codeEditor'
import type { CodeFormat, CodeProblem } from '~/utils/codeEditor'

// The Code view of a settings editor (issue 202): the body its form would
// send, as YAML or JSON, to read, change, copy and paste. What is typed is
// checked as it is typed, with the server's own schema, and once it passes it
// becomes the editor's draft, so the preview beside it follows and Save saves
// it. Text that doesn't pass is kept as it is, with what is wrong and on which
// line, and the draft stays as it last was. A change made to the draft from
// elsewhere (a discard, a save) is written back into the text.
//
// "Copy for an AI" copies a prompt with the settings and their JSON Schema, so
// a chat assistant can make the change asked for and answer with something to
// paste straight back; an answer pasted with its code fence is read from inside it.

const props = withDefaults(defineProps<{
  /** What is being edited, for the prompt and the schema. */
  kind: ConfigKind
  /** The body as the form would send it now. */
  value: unknown
  /** What the server checks the body with. */
  schema: z.ZodType
  /** The editor's own checks of the draft, beyond the schema (a name in use, two entries that overlap), shown once the code passes. */
  checks?: readonly string[]
  /** The settings edited here, when they are only some of the kind's: the schema copied for an AI has these alone. */
  keys?: readonly string[]
  /** Visible label of the text box. */
  label?: string
}>(), { checks: () => [], keys: undefined, label: 'Settings' })

const emit = defineEmits<{
  /** The text passes: this is the body it says, as the schema read it. */
  update: [value: unknown]
  /** Whether the text can't be used (it doesn't read, or the schema refuses it). */
  invalid: [invalid: boolean]
}>()

const id = useId()
const { format } = useEditorMode()
const text = ref(formatConfigCode(props.value, format.value))
const problems = ref<CodeProblem[]>([])
const status = ref('')

/** Checks the text and, when asked and it passes, hands the body to the editor. */
function check(apply: boolean) {
  const read = readConfigCode(text.value)
  if (!read.ok) {
    problems.value = [read.problem]
    emit('invalid', true)
    return
  }
  const checked = configCodeIssues(props.schema, read.value, text.value)
  problems.value = checked.problems
  emit('invalid', checked.problems.length > 0)
  if (apply && checked.problems.length === 0 && !sameJson(checked.data, props.value)) {
    echo = true
    emit('update', checked.data)
    void nextTick(() => {
      echo = false
    })
  }
}

// The editor's draft changing because of what was typed here comes back as a new `value`: that one is left alone, so the text stays as it was typed.
let echo = false
watch(() => props.value, (value) => {
  if (echo) return
  const read = readConfigCode(text.value)
  if (read.ok && sameJson(read.value, value)) return
  text.value = formatConfigCode(value, format.value)
  check(false)
}, { deep: true })

onMounted(() => check(false))
onBeforeUnmount(() => emit('invalid', false))

function onInput(event: Event) {
  text.value = (event.target as HTMLTextAreaElement).value
  status.value = ''
  check(true)
}

/** Writes what the text says in the other format. Text that doesn't read is left as it is: either is read whatever is chosen. */
function pickFormat(next: CodeFormat) {
  if (next === format.value) return
  format.value = next
  const read = readConfigCode(text.value)
  if (read.ok) {
    text.value = formatConfigCode(read.value, next)
    check(false)
  }
}

/** The lines the box is tall enough for: all of it, within reason. */
const rows = computed(() => Math.min(36, Math.max(10, text.value.split('\n').length + 1)))

// The clipboard

async function writeClipboard(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value)
    return true
  } catch {
    return false
  }
}

async function copy() {
  status.value = await writeClipboard(text.value)
    ? `Copied the ${CODE_FORMAT_LABELS[format.value]}.`
    : 'The browser didn\'t let the page copy: select the text and copy it yourself.'
}

async function paste() {
  let pasted: string
  try {
    pasted = await navigator.clipboard.readText()
  } catch {
    status.value = 'The browser didn\'t let the page read the clipboard: click in the box and paste with Ctrl+V or ⌘V.'
    return
  }
  if (pasted.trim() === '') {
    status.value = 'The clipboard is empty.'
    return
  }
  const read = readConfigCode(pasted)
  // Pasted from a chat, its fence and words around it are left behind; the code is written as the chosen format.
  text.value = read.ok ? formatConfigCode(read.value, format.value) : pasted
  check(true)
  status.value = problems.value.length === 0 ? 'Pasted.' : 'Pasted, but it needs fixing before it can be saved.'
}

// The schema, for the prompt. Asked for once a page, before the button is pressed, because a browser may only let the page copy straight after a click.
const jsonSchema = ref<unknown>(null)
onMounted(async () => {
  const whole = await configJsonSchema(props.kind)
  jsonSchema.value = props.keys ? schemaWithKeys(whole, props.keys) : whole
})

async function copyForAi() {
  const prompt = configAiPrompt(props.kind, text.value, format.value, jsonSchema.value)
  status.value = await writeClipboard(prompt)
    ? 'Copied a prompt for a chat assistant: paste it there, say what to change, and paste its answer back here.'
    : 'The browser didn\'t let the page copy.'
}

const editorProblems = computed(() => problems.value.length === 0 ? props.checks : [])
</script>

<template>
  <div class="code" data-testid="code-view">
    <div class="bar">
      <div class="formats" role="group" aria-label="Format">
        <button
          v-for="choice in CODE_FORMATS"
          :key="choice"
          type="button"
          class="format"
          :aria-pressed="format === choice"
          :data-testid="`code-format-${choice}`"
          @click="pickFormat(choice)"
        >
          {{ CODE_FORMAT_LABELS[choice] }}
        </button>
      </div>
      <div class="tools">
        <SettingsPillButton class="tool" data-testid="code-copy" @click="copy">
          <AppIcon :icon="Copy" :size="18" />
          Copy
        </SettingsPillButton>
        <SettingsPillButton class="tool" data-testid="code-paste" @click="paste">
          <AppIcon :icon="ClipboardPaste" :size="18" />
          Paste
        </SettingsPillButton>
        <SettingsPillButton class="tool" title="Copy the settings, what they can be and how to answer, to ask a chat assistant for a change" data-testid="code-copy-ai" @click="copyForAi">
          <AppIcon :icon="Sparkles" :size="18" />
          Copy for an AI
        </SettingsPillButton>
      </div>
    </div>

    <label :for="`${id}-text`" class="sd-label">{{ label }} as {{ CODE_FORMAT_LABELS[format] }}</label>
    <textarea
      :id="`${id}-text`"
      class="text"
      :value="text"
      :rows="rows"
      spellcheck="false"
      autocomplete="off"
      autocapitalize="off"
      autocorrect="off"
      wrap="off"
      :aria-invalid="problems.length > 0 ? 'true' : undefined"
      :aria-describedby="`${id}-check`"
      data-testid="code-text"
      @input="onInput"
    />

    <div :id="`${id}-check`" class="check">
      <ul v-if="problems.length > 0" class="problems" data-testid="code-problems">
        <li v-for="(problem, index) in problems" :key="index" class="sd-error">
          {{ problem.line ? `Line ${problem.line}: ${problem.message}` : problem.message }}
        </li>
        <li class="sd-hint">
          The form shows the last settings that passed.
        </li>
      </ul>
      <ul v-else-if="editorProblems.length > 0" class="problems" data-testid="code-editor-problems">
        <li v-for="(problem, index) in editorProblems" :key="index" class="sd-error">
          {{ problem }}
        </li>
      </ul>
      <p v-else class="sd-hint" data-testid="code-ok">
        These settings pass the server's checks. YAML and JSON are both read, and an answer pasted from a chat is read from inside its code block.
      </p>
    </div>
    <p class="sd-hint status" role="status" data-testid="code-status">
      {{ status }}
    </p>
  </div>
</template>

<style scoped>
.code {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.formats {
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border-radius: var(--radius-pill);
  background: var(--bg);
}

.format {
  min-height: 38px;
  padding: 0 14px;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: 14px;
  font-weight: 700;
  cursor: pointer;
}

.format[aria-pressed='true'] {
  background: var(--text);
  color: var(--bg);
}

.format:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}

.tools {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.tool {
  min-height: 40px;
  padding: 0 16px;
  font-size: 14px;
}

.text {
  box-sizing: border-box;
  width: 100%;
  padding: 14px 16px;
  border: 2px solid var(--line);
  border-radius: 16px;
  background: var(--bg);
  color: var(--text);
  font-family: ui-monospace, 'SFMono-Regular', 'Cascadia Mono', 'DejaVu Sans Mono', Menlo, Consolas, monospace;
  font-size: 14px;
  line-height: 1.5;
  tab-size: 2;
  resize: vertical;
}

.text:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}

.text[aria-invalid='true'] {
  border-color: var(--accent-ink);
}

.problems {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.status:empty {
  display: none;
}
</style>
