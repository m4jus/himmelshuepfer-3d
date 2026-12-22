# Sky Hopper 3D

A small 3D flying game for the browser: steer a little bird through the windows
in oncoming walls, alone or live against others. With every wall the game gets
faster and tighter.

(The repository is called *himmelshuepfer*, German for "sky hopper".)

## Play

1. Click **Code → Download ZIP** at the top of this page
   (or clone it: `git clone https://github.com/m4jus/himmelshuepfer-3d.git`).
2. Unzip the file.
3. Double-click `index.html` and the game starts in your browser.

Nothing to install and no internet connection needed: everything is in this
repo. Works best on a computer; on phones, opening downloaded HTML files is
often awkward. To play on a phone, use the container image below or any static
web host.

## How it works

Every wall has a window to fly through. About one in seven has a **second**,
tighter and colored one that holds a power-up. A ring on the next wall shows where you would hit it right
now: **green** = you fit, **red** = crash.

The game starts slowly and keeps getting faster. Later on some windows **move**,
**side wind** pushes you around and a **dragon** spits fireballs across the course.

Five worlds, picked at random online and selectable in solo play: **Sky**,
**Hell**, **Ice**, **Space** and **Sea**.

## Progression

- **Perfect combo**: pass a window close to its center for a *Perfect*. Perfects in
  a row multiply the points for each wall (×2, ×3 … up to ×5).
- **Embers**: float between some walls and are also earned for every
  perfect. They carry over between runs and buy birds, hats and trails, which
  everyone else sees online.
- **Daily quests**: three small goals every day, 10 embers each.
- **Medals** per world: bronze at 10, silver at 30, gold at 60 points.
- **Daily level**: one fixed course per day, the same for
  everyone. Links ending in `#tag-YYYYMMDD-world` open a specific day.

Progress is stored locally in the browser.

## Power-ups

In the second window that some walls have:

- **Shield** (blue): survives one crash into a wall or the ground
- **Slow-mo** (purple): slows the walls down for 5 seconds
- **Magnet** (red): pulls embers towards you for 10 seconds
- **Poop** (white, online only): lands on everyone else's face, every flap wipes some off
- **Gust** (green, online only): blows everyone else sideways

## Multiplayer

- **Live arena**, the default when the game runs from the container image: open
  the link and you are in. No rooms, no codes. A new race starts automatically a
  few seconds after the last one ended, and everyone (up to 32 players) flies
  the same course in a randomly picked world. A race lasts until the last bird
  is out. Highest score wins; ties go to whoever survived longer.
- **Spectating**: once you are out, or if you join mid-race, you follow the
  others; ‹ and › switch birds. *Just watch* keeps you a spectator.
- **Tricks for spectators**: spend coins on the bird you are watching. *Jinx*
  (1 coin) makes its next flap fail, *Poop* (2) lands in its face until it has
  flapped it off, *Meteor* (3) drops on the spot where it is flying, so it can
  dodge. You get coins from discs on the course, from your points when you crash
  (1 + 1 per 5 points) and 1 per race for just watching. They last until you
  leave the page.
- **Teams**: with 4 or more birds, every third race is red against blue.
- **Crown**: win two races in a row (against others) to wear it.
- **Emotes**: 😀 button or keys 1 to 6.
- **High scores**: all time, this week and today, kept by the server in a text file.
- **Ghost race** (*Race a ghost*), works everywhere, no server needed: after a
  solo run, *Challenge* copies a message containing your whole flight. Friends
  open the link, or paste the message under *Race a ghost*, and race your ghost
  on the same course.

There is no pause online: if you leave the tab, your bird keeps falling and
crashes. While a tab is in the background it does not enter new races.

*Play solo* leaves the arena for solo play, the daily level and ghost races.
Without a reachable server the game falls back to solo by itself.

Scores are reported by the players' browsers, so online play is meant for
friends, not for cheat-proof competition.

## Controls

| | Phone / tablet | Computer |
|---|---|---|
| Flap | tap anywhere | Space, ↑, W or click |
| Steer sideways | swipe left/right (works with a second finger too) | move the mouse, ← → or A/D |

Your high score is saved locally in the browser. The button at the top right
switches between music and effects, effects only, and silence.

Served over `https`, the game can be added to the home screen of a phone and
runs in full screen like an app.

## Tech

- The game is a single file: HTML, CSS and JavaScript in `index.html`
- The optional server in `server/` is Node.js with [ws](https://github.com/websockets/ws)
- 3D graphics with [three.js](https://threejs.org) r188, bundled in `lib/` (MIT license, see `lib/three-LICENSE`; rebuild with `npm ci && npm run build` in `lib/src`)
- Sound via the Web Audio API
- Runs on phones (portrait and landscape) and desktop

## Container image

On every push to `main`, GitHub Actions builds an image (amd64 + arm64) and
pushes it to the GitHub Container Registry:

```bash
docker run -d -p 8080:8080 -e SERVER=http://localhost:8080 -v skyhopper:/data ghcr.io/m4jus/himmelshuepfer-3d:latest
```

Open http://localhost:8080 and you are in the arena.

| Variable | Default | Meaning |
|---|---|---|
| `SERVER` | the address the page was opened with | Address the players' browsers connect to, e.g. `https://game.example.com`. It must be reachable for the players, and must be `https` if the page is served via `https`. |
| `HIGHSCORE_FILE` | `/data/highscores.txt` | Text file for the high scores, one tab-separated line per entry: score, name, world, date |
| `PAUSE_SECONDS` | `3` | Pause between two races, followed by a 3 second countdown |
| `RACE_SECONDS` | `0` | Maximum length of a race, `0` = unlimited |
| `TEAM_EVERY` | `3` | Every n-th race is a team race if 4 or more take part, `0` = never |
| `TZ` | `UTC` | Time zone for the *today* and *this week* high scores, e.g. `Europe/Berlin` |
| `PORT` | `8080` | Port the server listens on |

- Mount a volume at `/data`, otherwise the high scores are lost with the
  container. It must be writable for UID 1000 (Kubernetes: `fsGroup: 1000`).
- Run exactly **one replica**: the arena lives in memory.
- A reverse proxy must forward `/ws` as a WebSocket.
- `/healthz` is the health check. The image is based on `node:26-alpine` and
  runs as a non-root user (UID 1000).

Without a container: `cd server && npm ci && npm start`. `npm test` runs the server tests.

Tags: `latest` is always the newest image. Every image also gets a fixed version
`yyyy.mm.N`, e.g. `2026.12.1`, then `2026.12.2`. The same tag marks the commit in
git.

Kubernetes example:

```bash
kubectl create deployment himmelshuepfer --image=ghcr.io/m4jus/himmelshuepfer-3d:latest --port=8080
kubectl set env deployment/himmelshuepfer SERVER=https://game.example.com
kubectl expose deployment himmelshuepfer --port=80 --target-port=8080
```

## Security

- The image contains only Node and the game (no `npm`), runs as a non-root user and
  works with a read-only root file system; only `/data` needs to be writable.
- Every build is scanned with Trivy and is not published if it has fixable
  vulnerabilities. The published image is checked daily and rebuilt with a new version
  if an update fixes something.
- The server drops malformed or excessive messages, limits connections, and sends a
  Content Security Policy.
