# Development

The app lives in `calendar-app/`. It is a standalone pnpm project.

Prerequisites:

- Node 24 (see `.node-version`)
- pnpm, via corepack: `corepack enable`
- `ffmpeg` (with `ffprobe`) on the path, for the photo frame's videos and animations and for the tests that cover them: `sudo apt-get install ffmpeg` or `brew install ffmpeg`. Tests that need it are skipped with a message when it is missing.

```sh
cd calendar-app
pnpm install
pnpm dev
```

The dev server is at <http://localhost:3000>. [Pages and API](api.md) lists what it serves.

## Database

Events, sync status, display state, photo records, special days and star charts are stored in SQLite (`better-sqlite3`, with Drizzle ORM). The database is `wallcal.db` in the data folder, which is `/data` in production and `calendar-app/.data/` under `pnpm dev` (git-ignored). Set `WALLCAL_DATA_DIR` to use another folder. The folder is created if it is missing, and the server stops at start-up with a message if it can't open the database there.

Migrations run at start-up, so there is nothing to do by hand. After changing `server/db/schema.ts`, run `pnpm db:generate` and commit the new files in `server/db/migrations/`. CI fails if the schema and the migrations disagree. The build copies the migrations to `.output/server/db/migrations`, and `WALLCAL_MIGRATIONS_DIR` can point the server at a different folder.

## Checks

Checks, all run from `calendar-app/` and all run in CI:

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

`pnpm test` builds the app once, before the first of the e2e tests (`test/e2e`), and they all start that build. CI builds first and sets `WALLCAL_E2E_PREBUILT=1`, which tells the tests to use the build that is already in `.output`; do the same by hand to run them again without a rebuild.

The visual tests (`display.spec.ts` for the shell, `agenda.spec.ts` for the agenda view, `month.spec.ts` for the month view and `week-parts.spec.ts` for the week by part of day, `locations.spec.ts` for event locations in each of the views (with and without room, and never a changed "+N more"), `photo.spec.ts` for the photo frame, `week-photo.spec.ts` for the week and photo view, `custom-layout.spec.ts` for custom layouts, including the day grid and the star chart, and `layouts-editor.spec.ts` for the layouts editor, whose portrait pictures are in `portrait.spec.ts`) are Playwright screenshots at 2560×1440 with a frozen clock and fixture events, in both themes. `remote.spec.ts` does the same for the phone remote at 390×844, in the phone's light and dark settings, with the screen off, with a pinned month, and with the photo frame on, and with a Stars section, and checks that a tap sends the right command. They run against the built app, so build first:

```sh
pnpm build
pnpm test:visual          # compare with the baselines in test/visual/*-snapshots
pnpm test:visual:update   # refresh the baselines after a change to how the display looks
```

Playwright is pinned to an exact version in `package.json` because the baselines are only valid for the Chromium that goes with it. Make them with that Chromium (CI installs the same one with `playwright install chromium`) and look at each changed PNG before committing it. A failed run leaves a report in `playwright-report/` and the actual and diff images in `test-results/`; both are git-ignored, and CI uploads them. The `display` job in CI runs these tests.

`pnpm lint:fix` fixes what ESLint can. After `pnpm build`, `node .output/server/index.mjs` runs the production server.

## Complexity

A workflow (`.github/workflows/complexity.yml`) comments on every pull request to say whether it makes the app's code more complex. It is advice: a high score doesn't fail the check. To see the same report before pushing:

```sh
pnpm complexity              # this branch, with what isn't committed yet, against origin/main
```

It scores each function in the changed files of `app/`, `server/` and `shared/`, before and after, on two measures:

- **Cognitive complexity**, limit 15: how hard the function is to follow. Each branch or loop costs a point, and another for each level it is nested. It is SonarSource's measure, from `eslint-plugin-sonarjs`, with their limit.
- **Cyclomatic complexity**, limit 20: how many paths there are through the function, and so how many cases it takes to test. It is ESLint's `complexity` rule, with its limit. It counts `??` and `?.` too.

The comment says the code is more complex if any of these is true, unless the points over the limits went down overall, as when a very complex function is split up:

- A function is new and over a limit, or went over it.
- A function that was already over a limit gained 3 points or more.
- The functions that were already there gained more than 15 cognitive points between them.

New functions within the limits don't count against a pull request, however many there are, since a new feature always adds code. The numbers are at the top of `calendar-app/scripts/complexity-report.mjs`.

Some measures are left out on purpose. Studies find that [no measure predicts well how hard code is to understand](https://arxiv.org/abs/2303.07722), so a few that people can act on are better than one combined score, such as the maintainability index. Function length is left out because the services here are long functions that hold small ones (`createMqttBridge` is over 800 lines and scores 1). Vue templates aren't measured, only the scripts.

## The README's pictures

The pictures in the [README](../README.md) are the real pages showing a made-up family. The family, its events and its layouts are in `calendar-app/test/demo/`, and the photos on its wall are drawn by `scripts/draw-demo-photos.py`. To take the pictures again after a change to how the wall looks:

```sh
pnpm build
pnpm demo:images
```

They are written to `docs/images/`. Look at each one before committing it. They are not tests, and CI doesn't take or compare them.

## Versions

The app, the wall's page and the Pi agent share one version, in [`calendar-app/package.json`](../calendar-app/package.json), with the changes in [`calendar-app/CHANGELOG.md`](../calendar-app/CHANGELOG.md). They are updated separately, so the **Versions** section at the bottom of the remote says which one the server, the wall's page and the Pi agent are each running, and which are behind the server. An agent that says 0.1.0 is from before versions were kept.

Every pull request bumps the version, and the `version` job in CI fails if it doesn't. From `calendar-app/`:

```sh
pnpm bump minor "Show the versions on the remote"   # or patch, or major
```

That uses [changesets](https://github.com/changesets/changesets) to add the line to the changelog and bump the version from `main`'s, and copies it to the Pi agent. Commit what it changes. If another pull request merges first, the changelog conflicts: merge `main` (either side of a conflict in these files will do) and run the same command again, which replaces this branch's bump instead of adding another. Dependabot's pull requests are let through without one.
