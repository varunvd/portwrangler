# Changelog

All notable changes to PortWrangler are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). See RELEASING.md for how a release is made.

## [Unreleased]

### Added

- `npx portwrangler`: an interactive list of everything listening on a port, grouped by project (folder, name from package.json, pyproject.toml, Cargo.toml or go.mod, and git branch), with the start command, uptime, memory and CPU. Docker containers are grouped by Compose project.
- Probably-forgotten services are flagged with their memory use.
- Keys to open in the browser, stop (asks first), restart (shows the captured command and asks first), tail logs, copy the URL, filter, and group or ungroup by project.
- `portwrangler <port>`: what is on a port, in plain language, with one key to open, stop or copy its URL.
- `portwrangler run -- <command>`: when the port is busy, shows what uses it and offers to stop it or start on the next free port. Remembers the process for logs and restart.
- `portwrangler clean`: pick probably-forgotten servers and containers and stop them.
- `portwrangler list --json` for scripts.
- `portwrangler config update-check on|off`: an optional daily check for a newer version. It is off by default, and PortWrangler makes no network calls unless you turn it on.
- Safety: nothing is stopped without confirmation (`--yes` skips it, for scripts); only your own processes; never sudo; system processes are shown read-only.
- macOS and Linux, plus basic listing and stopping on Windows.
