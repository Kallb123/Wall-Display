// How an event's title is written on the wall, as an event style, a calendar's
// rule or a calendar sets it. Only what is drawn changes: the title is stored,
// and matched, as its calendar has it.

export const CASINGS = ['lowercase', 'uppercase', 'title'] as const
export type Casing = (typeof CASINGS)[number]
export const CASING_MESSAGE = `must be one of ${CASINGS.join(', ')}`

/** Words that `title` leaves small, except first, last or after a colon, dash or full stop. */
const SMALL_WORDS = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'from', 'in', 'into', 'nor', 'of', 'on', 'or', 'per', 'the', 'to', 'via', 'vs', 'with'])

/** A capitalised word longer than this is shouting ("SWIMMING"), not an abbreviation ("GCSE"). */
const LONGEST_ABBREVIATION = 4

const WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}'’]*/gu
/** A web or email address, or a dotted abbreviation: `example.com`, `a@b.org`, `e.g`. */
const ADDRESS = /[\p{L}\p{N}][.@][\p{L}\p{N}]|:\/\//u
/** What, straight before a word, makes it the start of a new part of the title. */
const NEW_PART = /(?:[:.!?|/([“"]|\s[-–—])\s*$/u

const isUpper = (text: string) => text === text.toUpperCase() && text !== text.toLowerCase()
const capitalise = (word: string) => word.replace(/^\p{L}/u, letter => letter.toUpperCase())

/** One word that matters: `swimming` and `SWIMMING` to `Swimming`, with `PE`, `iPhone` and `McDonald` left as they are. */
function importantWord(word: string, shouted: boolean): string {
  const letters = word.replace(/['’]\p{L}+$/u, '')
  if (isUpper(letters) && (shouted || letters.length > LONGEST_ABBREVIATION)) return capitalise(word.toLowerCase())
  if (/\p{Lu}/u.test(word.slice(1))) return word
  return capitalise(word)
}

function titleCase(title: string): string {
  // With no small letter anywhere, capitals say nothing about which words are abbreviations. A lone short word ("PE") still may be one.
  const words = [...title.matchAll(WORD)]
  const shouted = isUpper(title) && words.length > 1
  let index = 0
  return title.replace(WORD, (word, at: number) => {
    const first = index === 0
    const last = ++index === words.length
    const around = title.slice(title.lastIndexOf(' ', at) + 1).split(' ', 1)[0]!
    if (ADDRESS.test(around)) return word
    const small = word.toLowerCase()
    if (SMALL_WORDS.has(small) && !first && !last && !NEW_PART.test(title.slice(0, at))) return small
    return importantWord(word, shouted)
  })
}

/** The title in `casing`, or as it is when none is set. */
export function applyCasing(title: string, casing: Casing | null | undefined): string {
  switch (casing) {
    case 'lowercase': return title.toLowerCase()
    case 'uppercase': return title.toUpperCase()
    case 'title': return titleCase(title)
    default: return title
  }
}
