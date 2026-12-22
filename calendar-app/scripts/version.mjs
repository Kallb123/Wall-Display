// One version for the whole stack: the app, its wall page and the Pi agent. It
// lives in calendar-app/package.json, and is copied to the agent's __init__.py,
// which is what the agent reports over MQTT. Every pull request bumps it.
//
//   pnpm bump <major|minor|patch> "What changed"
//       Bumps the version from main's, with changesets, and adds the line to
//       CHANGELOG.md. Run it again to replace this branch's bump, for example
//       when another pull request has taken the same number.
//   pnpm bump:check [base]
//       Fails unless the version is above the base's (origin/main) and the
//       agent's matches it. CI runs this. It needs only Node and git.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = fileURLToPath(new URL('..', import.meta.url))
const PACKAGE = join(APP, 'package.json')
const CHANGELOG = join(APP, 'CHANGELOG.md')
const AGENT = join(APP, '..', 'pi-agent', 'src', 'wallcal_agent', '__init__.py')
const AGENT_LINE = /^__version__ = "(.*)"$/m
/** What a base from before the stack had a version counts as: the agent's version then. */
const FIRST = '0.1.0'

function fail(message) {
  console.error(message)
  process.exit(1)
}

function git(...args) {
  return execFileSync('git', args, { cwd: APP, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

/** A file in calendar-app as it is at `ref`, or null if it isn't there. */
function fileAt(ref, name) {
  return git('ls-tree', '--name-only', ref, '--', name).trim() === '' ? null : git('show', `${ref}:./${name}`)
}

function readPackage() {
  try {
    return JSON.parse(readFileSync(PACKAGE, 'utf8'))
  } catch {
    return fail('package.json is not valid JSON. If it has a merge conflict, resolve it first (either version will do).')
  }
}

const versionAt = ref => JSON.parse(fileAt(ref, 'package.json')).version ?? FIRST
const agentVersion = () => AGENT_LINE.exec(readFileSync(AGENT, 'utf8'))?.[1]

function isAbove(version, base) {
  const [a, b] = [version, base].map(text => text.split('.').map(Number))
  const index = a.findIndex((part, i) => part !== b[i])
  return index !== -1 && a[index] > b[index]
}

function check(base) {
  const { version } = readPackage()
  const before = versionAt(base)
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) fail(`package.json's version is not x.y.z: ${version}`)
  if (agentVersion() !== version) fail(`The app is ${version} but the Pi agent is ${agentVersion()}. Run "pnpm bump" to set both.`)
  if (!isAbove(version, before)) fail(`The version is ${version}, which is not above ${base}'s ${before}. Run: pnpm bump <major|minor|patch> "What changed"`)
  console.log(`${before} -> ${version}`)
}

function bump(level, message) {
  if (!['major', 'minor', 'patch'].includes(level) || !message?.trim()) fail('Usage: pnpm bump <major|minor|patch> "What changed"')
  try {
    git('fetch', '--quiet', 'origin', 'main')
  } catch {
    console.warn('Could not fetch main, so this bumps from the copy of origin/main that is here.')
  }

  // Start from main's version and changelog, so running it twice doesn't bump twice.
  const { name, ...rest } = readPackage()
  writeFileSync(PACKAGE, `${JSON.stringify({ name, ...rest, version: versionAt('origin/main') }, null, 2)}\n`)
  const changelog = fileAt('origin/main', 'CHANGELOG.md')
  if (changelog !== null) writeFileSync(CHANGELOG, changelog)
  else if (existsSync(CHANGELOG)) rmSync(CHANGELOG)

  const changeset = (...args) => execFileSync('pnpm', ['exec', 'changeset', ...args], { cwd: APP, stdio: 'inherit' })
  changeset('add', `--${level}`, name, '--message', message)
  changeset('version')

  const { version } = readPackage()
  writeFileSync(AGENT, readFileSync(AGENT, 'utf8').replace(AGENT_LINE, `__version__ = "${version}"`))
  check('origin/main')
}

const [command, ...args] = process.argv.slice(2)
if (command === 'check') check(args[0] ?? 'origin/main')
else bump(command, args[0])
