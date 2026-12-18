# PortWrangler

**See and control everything running on your localhost ports.**

<!-- To be replaced by the demo GIF (demo/out/demo.gif) once the Demo workflow has recorded it. -->

![PortWrangler: see and control everything running on your localhost ports](https://raw.githubusercontent.com/varunvd/portwrangler/main/assets/social-card.png)

PortWrangler shows every dev server, database and container listening on your machine,
grouped by the project it belongs to, and lets you open, stop, restart or clean them up
without knocking over anything else.

**Try it:**

```sh
npx portwrangler
```

Needs Node.js 22.12 or newer. Works on macOS and Linux; Windows has basic support.

## What you see

`lsof -i :3000` tells you `node` and a process ID. PortWrangler tells you it is `next dev` in
`shop-frontend` on branch `main`, started two days ago by `npm run dev`, using 600 MB, with
nobody connected to it, and offers to stop it.

- **Projects, not ports.** Every listening process is shown with its project folder and
  name (from `package.json`, `pyproject.toml`, `Cargo.toml` or `go.mod`), git branch, the
  command that started it, uptime, memory and CPU.
- **Grouped by project**, for example `shop-frontend (main)` → `:3000 next dev`,
  `:6006 storybook`. Or press `g` for one list sorted by port.
- **Docker containers**, grouped by Compose project, next to the code they belong to.
- **Probably forgotten.** A dev server or container that has run for hours with no open
  connections is flagged, with the memory you get back by stopping it (including the
  `npm run dev` that started it).

## Commands

| Command                            | What it does                                                                                                                                                                                 |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `portwrangler`                     | The interactive list (keys below). Without a terminal, it prints the list instead.                                                                                                           |
| `portwrangler 3000`                | What is on port 3000, in plain words, with one key to open it, stop it or copy its URL.                                                                                                      |
| `portwrangler run -- npm run dev`  | Runs the command. If its port is busy, says what is using it and offers to stop that or start on the next free port. Remembers the process, so you can follow its logs and restart it later. |
| `portwrangler clean`               | Lists what looks forgotten, with the memory each one would free, and stops the ones you pick.                                                                                                |
| `portwrangler list --json`         | The whole list as JSON, for scripts.                                                                                                                                                         |
| `portwrangler config update-check` | Turns the optional daily update check `on` or `off` (off unless you turn it on).                                                                                                             |

Run `portwrangler --help` or `portwrangler <command> --help` for every option.

## Keys

| Key                                | Action                                                                             |
| ---------------------------------- | ---------------------------------------------------------------------------------- |
| `↑` `↓` `PgUp` `PgDn` `Home` `End` | Move                                                                               |
| `o` or `Enter`                     | Open in the browser (localhost only)                                               |
| `k`                                | Stop the process and what started it (asks first)                                  |
| `r`                                | Restart: run the captured command again in its folder (shows it and asks first)    |
| `l`                                | Follow the logs (Docker containers, and processes started with `portwrangler run`) |
| `c`                                | Copy the URL, or a connection string such as `postgresql://localhost:5432`         |
| `/`                                | Filter by name, port, project, branch or folder                                    |
| `g`                                | Group by project, or one list sorted by port                                       |
| `f`                                | Show only what is probably forgotten                                               |
| `a`                                | Also show desktop apps and system processes (read-only)                            |
| `?`                                | Help                                                                               |
| `q` `Esc` `Ctrl+C`                 | Quit                                                                               |

## How it compares

|                                             | PortWrangler                        | `lsof -i :3000`, `ss -ltnp` | `kill $(lsof -ti :3000)` |
| ------------------------------------------- | ----------------------------------- | --------------------------- | ------------------------ |
| Shows what is listening                     | Yes                                 | Yes                         | –                        |
| Project, git branch and start command       | Yes                                 | No                          | –                        |
| Uptime, memory and CPU                      | Yes                                 | No (that takes `ps`)        | –                        |
| Docker containers, by Compose project       | Yes                                 | No                          | –                        |
| Finds forgotten servers                     | Yes                                 | No                          | –                        |
| Says what will stop, and asks first         | Yes (`--yes` skips it, for scripts) | –                           | No                       |
| Leaves programs connected to the port alone | Yes                                 | –                           | No (see below)           |
| Restarts with the original command          | Yes                                 | –                           | No                       |

`lsof -ti :3000` lists every process with a connection on port 3000, not only the server: a
browser with the page open can be on that list too. PortWrangler stops only the server you
picked (and the `npm run dev` or shell that started it), and checks right before stopping that
each process is still the one it showed you.

Kill-by-port tools are handy when you already know what is on a port and want it gone.
PortWrangler is for when you don't know yet: it shows what each port is first.

## Safety

- **Nothing is stopped without asking.** Every stop and restart shows what will happen and
  waits for `y`. `--yes` skips the question, for scripts; without a terminal and without
  `--yes`, nothing is stopped.
- **Only your own processes.** PortWrangler never uses sudo. Other users' processes and the
  operating system's are shown read-only (with `a`), and cannot be stopped from it.
- **Gentle first.** Stopping sends SIGTERM and waits 5 seconds. SIGKILL is only sent if you
  confirm it (or pass `--force`).
- **Nothing that would come straight back.** If launchd or systemd keeps a server running,
  PortWrangler says so and shows the command that stops it for good.
- **Restart only re-runs what it saw.** It uses the exact command captured from that process,
  in the folder it ran in, shows it and asks before running it. If the command is not
  known, it says so instead of guessing.
- **Fully local.** No telemetry and no network calls, except opening your own localhost URLs
  in the browser. The update check is off until you run
  `portwrangler config update-check on`; then it asks the npm registry, at most once a day,
  for the latest version number.

These rules have their own tests in [`test/unit/safety-rules.test.ts`](test/unit/safety-rules.test.ts).

## Platforms

| Platform | Support                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------ |
| macOS    | Full. Uses `lsof` and `ps`, which macOS includes.                                                      |
| Linux    | Full. Reads `/proc`, and uses `ss` when it is installed (it works without it, in slim containers too). |
| Windows  | Basic: the list, port lookup and stopping. `run` and restart are planned.                              |

Docker containers appear when the `docker` command works; without it, PortWrangler says so
and shows the rest. CI tests every change on Linux (Node.js 22, 24 and 26) and macOS (Node.js 22 and 26).

PortWrangler keeps its own files (the processes it started, their logs and your settings) in
`~/Library/Application Support/portwrangler` (macOS), `~/.local/state/portwrangler` (Linux,
or `$XDG_STATE_HOME/portwrangler`) or `%LOCALAPPDATA%\portwrangler` (Windows). Nothing leaves your machine.

## Limitations

- `portwrangler run` passes the command's output through PortWrangler to save the log. It
  sets `FORCE_COLOR`, so most tools keep their colours, but tools that check for a terminal
  may print a little differently.
- On macOS, restart uses your current environment variables, because macOS does not show the
  ones a process started with.
- A process that renames itself (some servers do) cannot be restarted, because the command
  that started it is not visible. Start it with `portwrangler run` next time.

## Contributing

Issues and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Report
security problems privately, as described in [SECURITY.md](SECURITY.md).

## Licence

[MIT](LICENSE)
