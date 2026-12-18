# The demo

The GIF in the README, the video and the Product Hunt screenshots are recorded with
[VHS](https://github.com/charmbracelet/vhs) from the tapes in `tapes/`, so they can be
recorded again after any change.

## How the "messy machine" is staged

PortWrangler shows everything that listens on a port, so the recordings are made on a fresh
GitHub runner where nothing else is running. [`machine.mjs`](machine.mjs) sets the stage:

- Six project folders under `~/code`, each with a manifest (`package.json` or
  `pyproject.toml`) and a git branch.
- Stand-in dev servers started the usual way (`npm run dev`, `npm run storybook`,
  `uvicorn ...`, `hugo server`, `node server.js`). [`stand-in.cjs`](stand-in.cjs) and
  [`stand-in.py`](stand-in.py) listen on the port and hold about as much memory as the real
  tools do, so PortWrangler sees real processes, ports and memory use. hugo is a single
  binary rather than a Node.js script, so its stand-in also takes hugo's command line as its
  process title.
- Two Docker containers from `shop-api/compose.yaml` (redis and a mail catcher).
- A visitor ([`visitor.cjs`](visitor.cjs)) that keeps connections open to the servers that are
  "in use", the way a browser tab or an app does. The others have no connections.
- `PORTWRANGLER_DEMO_CLOCK_SHIFT_HOURS=51` makes every process and container look 51 hours
  older than it is, so servers started a minute ago look like the forgotten ones on a real
  machine. It changes how old things look, nothing else.

## Recording

Run the **Demo** workflow (Actions → Demo → Run workflow). It installs PortWrangler from the
packed package, starts the machine, runs the tapes and uploads the results as the `demo`
artifact:

| File                     | Size      | Used for                                |
| ------------------------ | --------- | --------------------------------------- |
| `demo.gif`, `demo.mp4`   | 1270×760  | README, site, Product Hunt (about 15 s) |
| `video.mp4`              | 1920×1080 | Product Hunt video (about 50 s)         |
| `gallery-1-projects.png` | 1270×760  | Product Hunt gallery                    |
| `gallery-2-port.png`     | 1270×760  | Product Hunt gallery                    |
| `gallery-3-run.png`      | 1270×760  | Product Hunt gallery                    |
| `gallery-4-clean.png`    | 1270×760  | Product Hunt gallery                    |
| `gallery-5-confirm.png`  | 1270×760  | Product Hunt gallery                    |

The GIF and the screenshots are committed in `demo/out/`, where the README and the site use
them: copy new ones there and commit them. The videos are not committed (git would keep every
version of them forever); they stay in the artifact, and `demo/out/*.mp4` is ignored, so a
copy can be kept next to the others.

To try the machine on your own computer, start it on shifted ports so it cannot clash with
your own servers, and stop it when you are done (it only stops what it started):

```sh
node demo/machine.mjs start --root /tmp/pw-demo --port-offset 40000 --no-docker
PORTWRANGLER_DEMO_CLOCK_SHIFT_HOURS=51 npx portwrangler
node demo/machine.mjs stop --root /tmp/pw-demo
```

Your own servers show up there too, so do not record on your own computer, and do not run
`portwrangler clean` against it with everything selected.
