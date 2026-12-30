# Notes for coding agents

The app is in `calendar-app/` (Nuxt 4, pnpm, Node 24). Run commands from there.

## Before you push: run what CI runs

CI (`.github/workflows/ci.yml`) has three jobs for the app. All must pass.

**`version` job:** every pull request bumps the stack's version. Run this once
per pull request, with `patch` for a fix, docs or tests and `minor` for something
new, and commit what it changes:

```bash
pnpm bump minor "What changed, as a line for the changelog"
```

If `main` moves on and `CHANGELOG.md` or the version conflicts, merge `main`,
take either side of those conflicts, and run it again. It starts from `main`'s
version, so it replaces your bump rather than adding a second. Don't edit the
version by hand: it is also in the Pi agent's `__init__.py`.

**`app` job:**

```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm build
pnpm test
```

**`display` job (visual tests):**

```bash
pnpm build
pnpm test:visual:browser   # once per machine: the Chromium the baselines need
pnpm test:visual
```

`pnpm test` does **not** run the visual tests. A change can pass lint, typecheck,
build and every unit, component and e2e test, and still fail CI here. **Always
run `pnpm test:visual` before pushing a change to anything under `app/`**
(pages, components, CSS, `app/utils`) or to `shared/` code the pages render.
`pnpm test:visual` serves the built app (`.output/`), so run `pnpm build` first
and again after every change.

**Complexity comment:** a separate workflow comments on the pull request if it
makes the code more complex. It doesn't block, but run `pnpm complexity` before
pushing and split up a function that it flags, where that makes it clearer. See
"Complexity" in `docs/development.md`.

### Visual baselines

The screenshots in `test/visual/*-snapshots/` are pixel baselines
(`maxDiffPixelRatio: 0.002`). Any visible change to a page fails every test
whose screenshot includes it, including pages you didn't touch. Shared chrome
breaks screenshots across tabs. For example, an extra settings tab made the
tab bar wrap on a phone, which changed every full-page phone screenshot of
the settings pages (Layouts, Stars, Special days).

When the change is intended:

1. Run the whole visual suite and note every test that fails.
2. Look at each failure's `*-diff.png` and `*-actual.png` in `test-results/`.
   Only update a baseline when the difference is the change you meant.
3. Update only those tests, by file and line:
   ```bash
   pnpm exec playwright test test/visual/settings.spec.ts:336 --update-snapshots
   ```
   (`pnpm test:visual:update` rewrites every baseline. Only use it when you
   mean to.)
4. Run the whole visual suite again, check that it passes, and commit the
   changed `.png` files with the change that caused them.

Baselines must come from the Chromium build that matches the pinned
`@playwright/test` version in `package.json`, because a different build draws
different pixels. Get it with:

```bash
pnpm test:visual:browser
```

This runs `scripts/visual-browser.sh`. It asks Playwright which build it wants
and installs it where Playwright looks (`PLAYWRIGHT_BROWSERS_PATH`, else its
default cache). If that build is already there, it does nothing, so run it
before the visual tests every time. Run it again after a Playwright upgrade.

In a Claude Code cloud session, don't trust the Chromium that comes in
`/opt/pw-browsers`. It is whatever build the session image was made with, and
it can be older than the pinned Playwright: the tests then fail to launch with
"Executable doesn't exist". `playwright install` can't fix it there, because
its download host (cdn.playwright.dev) is blocked. The script gets the same
build (Chrome for Testing) from storage.googleapis.com, which is allowed, and
adds it to `/opt/pw-browsers`. After that, `pnpm test:visual` works as it is.

If the baselines that you didn't touch fail on your machine too, your renderer
doesn't match CI's. Fix that rather than regenerating them.

## Other things that have caught people out

- **The config lives in the database.** `config.yaml` (and `config.dev.yaml`
  under `pnpm dev`) is copied into SQLite on the first start and not read
  after that. An edit to the YAML only logs a warning. Start with
  `WALLCAL_CONFIG_RECOPY=all` (or the top-level keys you changed), or delete
  the data folder, to use it. Code reads the config with `useConfig()`, which
  is the database's config as it is now, and writes it with
  `useConfigStore().write()`.

- **Auto-imports share one namespace.** Nuxt auto-imports every export from
  `app/utils/*` and `app/composables/*`. If two files export the same name,
  one silently shadows the other everywhere. `pnpm typecheck` and
  `pnpm build` only show this as a `Duplicated imports` warning. Check new
  exports for an existing name (`grep -rn "export function <name>" app/`).
- **Settings and remote APIs never return secrets.** Routes under
  `server/api/settings/` copy out named fields only: no Home Assistant token,
  MQTT credentials, PIN, API keys, ICS addresses or credentials in a URL. The
  e2e tests in `test/e2e/settings.test.ts` check every GET route for these
  secrets, so add a new route to those lists.
- **Settings tabs** are listed in `app/pages/settings.vue`, and
  `test/nuxt/settings.test.ts` checks the exact list. If you add a tab, update
  that test and the visual baselines (see above).
