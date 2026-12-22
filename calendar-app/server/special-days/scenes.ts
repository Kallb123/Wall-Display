import { and, asc, eq } from 'drizzle-orm'
import type { SpecialDaySceneInput, SpecialDayScene } from '../../shared/special-days'
import type { Db } from '../db/client'
import type { SceneArtSlot } from './art-errors'
import { specialDays, specialDayScenes } from '../db/schema'
import { SpecialDayError, joinList } from './errors'
import type { DayRef } from './errors'
import { copyName, slugFor, toSpecialDayScene } from './rows'

// Reads and writes the scenes (architecture §6.1): looks that special days
// share. Like the day store, it only stores. What a scene does to the wall is
// worked out in shared/special-days.ts.

/** The columns an edit sets. The art files are not here: they are set by the upload routes. */
function editableColumns(input: SpecialDaySceneInput) {
  return {
    name: input.name,
    lead: input.lead,
    // The table insists on a lead in days exactly when the lead is `days`.
    leadDays: input.lead === 'days' ? input.lead_days : null,
    takeover: input.takeover,
    takeoverLead: input.takeover_lead,
    takeoverLeadDays: input.takeover_lead === 'days' ? input.takeover_lead_days : null,
    greeting: input.greeting,
    palette: input.palette,
    animation: input.animation,
  }
}

/** Every scene, by name. */
export function listScenes(db: Db): SpecialDayScene[] {
  return db.select().from(specialDayScenes).orderBy(asc(specialDayScenes.name), asc(specialDayScenes.id)).all().map(toSpecialDayScene)
}

export function getScene(db: Db, id: string): SpecialDayScene | undefined {
  const row = db.select().from(specialDayScenes).where(eq(specialDayScenes.id, id)).get()
  return row && toSpecialDayScene(row)
}

/** Art files a new scene starts with, by slot. A starter scene has its own; one made in the editor has none. */
export type SceneArt = Partial<Record<SceneArtSlot, string>>

/** Stores a new scene under a slug of its name, with any art it starts with, and returns it. */
export function createScene(db: Db, input: SpecialDaySceneInput, now: Date, art: SceneArt = {}): SpecialDayScene {
  const taken = new Set(db.select({ id: specialDayScenes.id }).from(specialDayScenes).all().map(row => row.id))
  const id = slugFor(input.name, taken, 'scene')
  const row = db.insert(specialDayScenes).values({
    id,
    ...editableColumns(input),
    tileArt: art.tile ?? null,
    fullArt: art.full ?? null,
    fullArtPortrait: art['full-portrait'] ?? null,
    backdropArt: art.backdrop ?? null,
    backdropArtPortrait: art['backdrop-portrait'] ?? null,
    createdAt: now,
    updatedAt: now,
  }).returning().get()
  return toSpecialDayScene(row)
}

/**
 * Replaces everything the editor sets, keeping the id and the art, and returns
 * the scene. Null if there is none with that id. The days using it keep their
 * own `updated_at`, so which of two days on one date wins doesn't change.
 */
export function updateScene(db: Db, id: string, input: SpecialDaySceneInput, now: Date): SpecialDayScene | null {
  const row = db.update(specialDayScenes).set({ ...editableColumns(input), updatedAt: now }).where(eq(specialDayScenes.id, id)).returning().get()
  return row ? toSpecialDayScene(row) : null
}

/** An independent copy under the name "Copy of …", art files shared. Null if there is no such scene. */
export function duplicateScene(db: Db, id: string, now: Date): SpecialDayScene | null {
  return db.transaction((tx) => {
    const row = tx.select().from(specialDayScenes).where(eq(specialDayScenes.id, id)).get()
    if (!row) return null
    const taken = new Set(tx.select({ id: specialDayScenes.id }).from(specialDayScenes).all().map(other => other.id))
    const name = copyName(row.name)
    const copy = tx.insert(specialDayScenes).values({ ...row, id: slugFor(name, taken, 'scene'), name, createdAt: now, updatedAt: now }).returning().get()
    return toSpecialDayScene(copy)
  })
}

/** The days that use the scene, in calendar order. */
export function daysUsingScene(db: Pick<Db, 'select'>, id: string): DayRef[] {
  return db.select({ id: specialDays.id, name: specialDays.name }).from(specialDays)
    .where(eq(specialDays.sceneId, id))
    .orderBy(asc(specialDays.month), asc(specialDays.day), asc(specialDays.name), asc(specialDays.id))
    .all()
}

/**
 * Deletes a scene. One still in use is refused with a 409 naming its days,
 * unless `detach` is set: then each day first takes the scene's value for every
 * part of the look it left empty (`lead` with `lead_days`, and
 * `takeover_lead` with `takeover_lead_days`), and leaves the
 * scene, so the wall looks the same afterwards. A detached day's `updated_at`
 * is left alone for the same reason. All in one transaction. Returns the art
 * files the scene held (tile and full, without duplicates), so the caller can
 * remove those nothing refers to; after a detach the days still refer to them,
 * so they stay. Null if there was no such scene.
 */
export function deleteScene(db: Db, id: string, { detach = false }: { detach?: boolean } = {}): string[] | null {
  return db.transaction((tx) => {
    const scene = tx.select().from(specialDayScenes).where(eq(specialDayScenes.id, id)).get()
    if (!scene) return null

    const users = tx.select().from(specialDays).where(eq(specialDays.sceneId, id)).all()
    if (users.length > 0 && !detach) {
      const days = daysUsingScene(tx, id)
      throw new SpecialDayError(409, `Scene "${scene.name}" is used by ${joinList(days.map(day => day.name))}`, days)
    }

    for (const day of users) {
      const ownLead = day.lead !== null
      const ownTakeoverLead = day.takeoverLead !== null
      const ownArt = day.fullArt !== null || day.fullArtPortrait !== null || day.backdropArt !== null || day.backdropArtPortrait !== null
      tx.update(specialDays).set({
        sceneId: null,
        lead: ownLead ? day.lead : scene.lead,
        leadDays: ownLead ? day.leadDays : scene.leadDays,
        tileArt: day.tileArt ?? scene.tileArt,
        takeover: day.takeover ?? scene.takeover,
        takeoverLead: ownTakeoverLead ? day.takeoverLead : scene.takeoverLead,
        takeoverLeadDays: ownTakeoverLead ? day.takeoverLeadDays : scene.takeoverLeadDays,
        // The full arts and the backdrops move together, as `effectiveLook` takes them.
        fullArt: ownArt ? day.fullArt : scene.fullArt,
        fullArtPortrait: ownArt ? day.fullArtPortrait : scene.fullArtPortrait,
        backdropArt: ownArt ? day.backdropArt : scene.backdropArt,
        backdropArtPortrait: ownArt ? day.backdropArtPortrait : scene.backdropArtPortrait,
        greeting: day.greeting ?? scene.greeting,
        palette: day.palette ?? scene.palette,
        animation: day.animation ?? scene.animation,
        // Set to itself: left out, the column's on-update default would stamp it.
        updatedAt: day.updatedAt,
      }).where(and(eq(specialDays.id, day.id), eq(specialDays.sceneId, id))).run()
    }
    tx.delete(specialDayScenes).where(eq(specialDayScenes.id, id)).run()
    return [...new Set([scene.tileArt, scene.fullArt, scene.fullArtPortrait, scene.backdropArt, scene.backdropArtPortrait].filter((name): name is string => name !== null))]
  })
}

/**
 * Points one art slot of a scene at a stored file, or at nothing (null).
 * Bumps the scene's `updated_at` only: the days using it keep theirs, so which
 * of two days on one date wins doesn't change. Returns the scene and the file
 * the slot held before, so the caller can remove it if nothing else refers to
 * it. Null if there is no such scene.
 */
export function setSceneArt(db: Db, id: string, slot: SceneArtSlot, name: string | null, now: Date): { scene: SpecialDayScene, previous: string | null } | null {
  const column = { 'tile': 'tileArt', 'full': 'fullArt', 'full-portrait': 'fullArtPortrait', 'backdrop': 'backdropArt', 'backdrop-portrait': 'backdropArtPortrait' } as const satisfies Record<SceneArtSlot, string>
  return db.transaction((tx) => {
    const before = tx.select().from(specialDayScenes).where(eq(specialDayScenes.id, id)).get()
    if (!before) return null
    const row = tx.update(specialDayScenes).set({ [column[slot]]: name, updatedAt: now }).where(eq(specialDayScenes.id, id)).returning().get()
    return { scene: toSpecialDayScene(row), previous: before[column[slot]] }
  })
}
