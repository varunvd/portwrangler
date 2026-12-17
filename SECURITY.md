# Security

PortWrangler runs on your machine and can stop processes, so a security problem in it matters.

## Reporting a problem

Please report it privately through GitHub: on the repository's **Security** tab, choose
**Report a vulnerability**. Do not open a public issue. You will get an answer within a week.

Examples of what counts:

- PortWrangler stops, restarts or signals a process it should not: another user's, a system
  process, or one other than the one the user confirmed.
- It runs a command the user did not see and confirm, or gains privileges (sudo or similar).
- It sends anything off the machine, or makes a network call other than opening a localhost
  URL or the opt-in update check.
- Files it writes (its process list and logs) are readable by other users.

## Supported versions

Fixes go into the latest release. Upgrade with `npx portwrangler@latest`, or
`npm install -g portwrangler@latest` if you installed it globally.
