import type { DisplayPreferences, PeopleStatus, PersonPreferences, PreferencesStatus, SharedPreferences } from '../../shared/settings'
import type { AppConfig } from '../config/schema'
import { ConfigRefusedError } from '../config/store'
import type { ConfigStore } from '../config/store'
import type { EventBus } from '../events/bus'
import {
  capabilitiesOf,
  checkDisplayValues,
  checkSharedValues,
  parseDisplayUpdate,
  parsePersonUpdate,
  parseSharedUpdate,
  readDisplayPreferences,
  readPersonPreferences,
  readSharedPreferences,
  refusalMessage,
  sameValues,
  writeDisplayPreferences,
  writePersonPreferences,
  writeSharedPreferences,
} from './preferences'
import type { Fields } from './preferences'

// The preferences the settings page changes (PR 5.6): a display's look and
// behaviour, the ones every display shares, and each person's colour and
// initial. They are parts of the config, which is kept in the database (issue
// 207), so a save writes them into the config store, and the config in force
// changes at once. The services that care read it again when the bus says
// `settings.updated` (or, for a person's colour or initial, `people.updated`).

/** A save the preferences' rules refuse. Nothing was saved. The route answers 400 with `fields` as `data`. */
export class PreferencesRefusedError extends Error {
  readonly fields: Fields

  constructor(fields: Fields) {
    super(refusalMessage(fields))
    this.name = 'PreferencesRefusedError'
    this.fields = fields
  }
}

/** A save for a person who is not in the config. The route answers 404. */
export class UnknownPersonError extends Error {
  readonly personId: string

  constructor(personId: string) {
    super(`Unknown person "${personId}"`)
    this.name = 'UnknownPersonError'
    this.personId = personId
  }
}

/** A save for a display that is not in the config. The route answers 404. */
export class UnknownDisplayError extends Error {
  readonly displayId: string

  constructor(displayId: string) {
    super(`Unknown display "${displayId}"`)
    this.name = 'UnknownDisplayError'
    this.displayId = displayId
  }
}

export interface SettingsStore {
  /** The config in force. A new object after each save that changed something, so hold on to the store, not the result. */
  config: () => AppConfig
  /** Each display's preferences and the shared ones, as they are in force. */
  status: () => PreferencesStatus
  /** Saves a display's preferences. Throws `UnknownDisplayError` or `PreferencesRefusedError`. `update` is the request body as it came, so it is checked here. */
  updateDisplay: (displayId: string, update: unknown) => PreferencesStatus
  /** The same for the preferences every display shares. */
  updateShared: (update: unknown) => PreferencesStatus
  /** Each person's colour and initial, as they are in force. */
  peopleStatus: () => PeopleStatus
  /** Saves a person's colour or initial. Throws `UnknownPersonError` or `PreferencesRefusedError`. */
  updatePerson: (personId: string, update: unknown) => PeopleStatus
}

export interface SettingsStoreOptions {
  config: ConfigStore
  bus: EventBus
}

export function createSettingsStore({ config: store, bus }: SettingsStoreOptions): SettingsStore {
  function status(): PreferencesStatus {
    const config = store.config()
    const capabilities = capabilitiesOf(config)
    return {
      displays: config.displays.map(display => ({ id: display.id, name: display.name, values: readDisplayPreferences(display) })),
      shared: { values: readSharedPreferences(config) },
      photos_configured: capabilities.photos,
      alarm_configured: capabilities.alarm,
      mqtt_configured: config.mqtt !== undefined,
    }
  }

  function peopleStatus(): PeopleStatus {
    return { people: store.config().people.map(person => ({ id: person.id, name: person.name, values: readPersonPreferences(person) })) }
  }

  /** Writes the change into the config. A problem the config's own rules find (none of the preferences' own checks did) is reported against the body as a whole. */
  function save(write: (raw: Record<string, unknown>) => void): void {
    const raw = store.raw() as Record<string, unknown>
    write(raw)
    try {
      store.write(raw)
    } catch (error) {
      if (error instanceof ConfigRefusedError) throw new PreferencesRefusedError({ _: error.problems.join('; ') })
      throw error
    }
  }

  function snapshot() {
    const config = store.config()
    return { displays: new Map(config.displays.map(display => [display.id, readDisplayPreferences(display)])), shared: readSharedPreferences(config) }
  }

  function emitIfChanged(before: ReturnType<typeof snapshot>): void {
    const after = snapshot()
    const displayIds = [...after.displays.keys()].filter(id => !sameValues(before.displays.get(id), after.displays.get(id)))
    const shared = !sameValues(before.shared, after.shared)
    if (displayIds.length > 0 || shared) bus.emit('settings.updated', { displayIds, shared })
  }

  return {
    config: () => store.config(),
    status,
    peopleStatus,

    updatePerson(personId, update) {
      const person = store.config().people.find(item => item.id === personId)
      if (!person) throw new UnknownPersonError(personId)

      const parsed = parsePersonUpdate(update)
      if (!parsed.ok) throw new PreferencesRefusedError(parsed.fields)

      const before: PersonPreferences = readPersonPreferences(person)
      save(raw => writePersonPreferences(raw, personId, parsed.set))
      const after = readPersonPreferences(store.config().people.find(item => item.id === personId)!)
      if (!sameValues(before, after)) bus.emit('people.updated', { personIds: [personId] })
      return peopleStatus()
    },

    updateDisplay(displayId, update) {
      const config = store.config()
      const display = config.displays.find(item => item.id === displayId)
      if (!display) throw new UnknownDisplayError(displayId)

      const parsed = parseDisplayUpdate(update)
      if (!parsed.ok) throw new PreferencesRefusedError(parsed.fields)

      const values: DisplayPreferences = { ...readDisplayPreferences(display), ...parsed.set }
      const problems = checkDisplayValues(values, capabilitiesOf(config))
      if (Object.keys(problems).length > 0) throw new PreferencesRefusedError(problems)

      const before = snapshot()
      save(raw => writeDisplayPreferences(raw, displayId, parsed.set))
      emitIfChanged(before)
      return status()
    },

    updateShared(update) {
      const parsed = parseSharedUpdate(update)
      if (!parsed.ok) throw new PreferencesRefusedError(parsed.fields)

      const config = store.config()
      const values: SharedPreferences = { ...readSharedPreferences(config), ...parsed.set }
      const problems = checkSharedValues(values, capabilitiesOf(config), Object.keys(parsed.set))
      if (Object.keys(problems).length > 0) throw new PreferencesRefusedError(problems)

      const before = snapshot()
      save(raw => writeSharedPreferences(raw, parsed.set))
      emitIfChanged(before)
      return status()
    },
  }
}
