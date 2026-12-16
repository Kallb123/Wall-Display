import type { ConfigKindEntry } from '../../../shared/config-kinds'
import { configKinds } from '../../schemas/catalogue'

// What the settings page can edit as code (issue 202), for an LLM agent or a
// script: each kind with what it is, the routes that read and write it and
// where its JSON Schema is. Reading is open, like the rest of the reads, and
// holds no secret.
export default defineEventHandler((): ConfigKindEntry[] => configKinds())
