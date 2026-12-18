# Contributing to PortWrangler

Thank you for helping. Bug reports, ideas and pull requests are all welcome. For anything
bigger than a small fix, open an issue first so we can agree on the approach.

## Setting up

You need Node.js 22.12 or newer (`nvm use` picks the version in `.nvmrc`) and
[gitleaks](https://github.com/gitleaks/gitleaks#installing) for the pre-commit secret scan
(`brew install gitleaks` on macOS).

```sh
git clone https://github.com/varunvd/portwrangler.git
cd portwrangler
npm ci          # also points git at .githooks, so every commit is scanned for secrets
npm run build
node bin/portwrangler.js
```

`npm run dev` rebuilds on every change.

## Checks

CI runs all of these on Linux (Node 22, 24 and 26) and macOS (Node 22 and 26), plus the basics on Windows:

| Command                 | What it checks                                                      |
| ----------------------- | ------------------------------------------------------------------- |
| `npm run lint`          | ESLint                                                              |
| `npm run format:check`  | Prettier (`npm run format` fixes it)                                |
| `npm run typecheck`     | TypeScript                                                          |
| `npm test`              | All tests (`npm run test:unit` or `npm run test:integration` alone) |
| `npm run check:package` | What `npm publish` would upload (after `npm run build`)             |

The tests:

- `test/unit`: parsers fed with recorded `lsof`, `ps`, `ss` and `/proc` output
  (`test/fixtures`), project detection, grouping, the safety rules, the command line.
- `test/ui`: the interactive screens, driven with ink-testing-library.
- `test/integration`: real throwaway servers on random ports. They only ever stop processes
  the test itself started. The Docker test is skipped when Docker is not running.

## The safety rules

PortWrangler acts on people's machines, so these rules are not negotiable, and
[`test/unit/safety-rules.test.ts`](test/unit/safety-rules.test.ts) enforces most of them:

- Never stop anything without a confirmation (or `--yes`). Re-check each process's identity
  (pid, start time, owner) right before signalling it.
- Only the current user's processes. Never run sudo or any other privilege tool, never run a
  shell, and send signals only through `safeKill` in `src/safety.ts`.
- Restart only re-runs a command captured from that process, and shows it first.
- No network calls except opening localhost URLs and the opt-in update check in
  `src/update-check.ts`. No telemetry, ever.

## Where things are

| Path              | What it holds                                                                   |
| ----------------- | ------------------------------------------------------------------------------- |
| `src/discovery/`  | One snapshot of listeners, processes and containers, per platform               |
| `src/services.ts` | Turning a snapshot into services and groups; "probably forgotten"               |
| `src/project.ts`  | Project folder, name and git branch                                             |
| `src/actions/`    | Stop, restart, logs, open, copy, and port guessing for `run`                    |
| `src/commands/`   | `list`, `<port>`, `run`, `clean` and `config`                                   |
| `src/ui/`         | The interactive screens (Ink)                                                   |
| `src/program.ts`  | The command line                                                                |
| `src/safety.ts`   | What may never be touched, and the only way to send a signal                    |
| `demo/`           | The staged demo machine and the VHS tapes ([demo/README.md](demo/README.md))    |
| `site/`           | The one-page site for GitHub Pages (published by `.github/workflows/pages.yml`) |
| `assets/`         | The logo and the link-preview card ([assets/README.md](assets/README.md))       |

Environment variables for development and tests:

- `PORTWRANGLER_HOME`: where PortWrangler keeps its files (instead of the usual folder).
- `PORTWRANGLER_NO_DOCKER=1`: skip Docker.
- `PORTWRANGLER_NO_SS=1`: on Linux, read `/proc` instead of running `ss`.
- `PORTWRANGLER_DEMO_CLOCK_SHIFT_HOURS`: only for recording the demo; see `demo/README.md`.

## Pull requests

- Keep each one focused, with tests for what it changes.
- Add a line under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md) for anything a user would
  notice.
- Contribute only code you wrote yourself or that is under a licence compatible with MIT.
  By opening a pull request you agree that it is released under the project's
  [MIT licence](LICENSE).

Releases are described in [RELEASING.md](RELEASING.md).
