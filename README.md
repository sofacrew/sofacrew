# Sofacrew

[Français](README.fr.md)

**Watch your own videos together, in sync, with friends who only need a link.**

Sofacrew is a self-hosted synchronised video player. You drop video files into a folder, Sofacrew prepares them once, and you open a *room*: everyone watches in their own browser, and play, pause and seeking are shared. Guests need no account and install nothing.

> **Status: early (0.x).** It works well for its author and is covered by an extensive test suite, but it has been run on very few machines. Expect rough edges, and read the [limits](#known-limits) before relying on it.

![The Sofacrew console: the library arranged by series, with encode and room buttons](docs/images/console.png)

![A room: the video with its subtitles and a Skip intro button, the viewers, the episode list and the room log](docs/images/room.png)

*The screenshots use made-up series and synthetic videos.*

## What it is for, and what it is not

Sofacrew is made for **a handful of friends watching their own files together**. It plays video files that you put on your own machine, to the people you invite with a link.

It is not a streaming service: it provides no content, has no catalogue, does not search, download or index anything, and is not meant to be opened to the public. Watch and share only what you have the right to.

## Why Sofacrew

- **A link is all your guests need.** No account on your server, no app to install, no matching file on their side. A room link carries its own token and opens that room's episodes, nothing else.
- **No lag, by design.** Files are transcoded once, ahead of time, to HLS. Nothing is ever transcoded on the fly while people are watching.
- **Several audio tracks, real subtitles.** Each source audio track becomes its own HLS rendition, so viewers switch audio during playback. ASS subtitles are rendered with their original styling and embedded fonts ([JASSUB](https://github.com/ThaUnknown/jassub)); each viewer picks their own audio and subtitles, and only the playback position is shared.
- **A host console.** Library arranged by series, new/watched tracking, a playlist mode that chains episodes from several series, adding episodes to a running room, locking a room, kicking a viewer.
- **Careful with security.** Host password with brute-force protection, per-room tokens, validated inputs and paths, a hardened HTTP and WebSocket layer. See [Security](#security).
- **English and French** interface, chosen from the browser language (switch at any time with the `EN | FR` buttons).

## Requirements

- [Node.js](https://nodejs.org/) 20 or later (a current LTS release is best)
- [ffmpeg and ffprobe](https://ffmpeg.org/) on your `PATH`
- A video encoder: Sofacrew tries NVIDIA (`h264_nvenc`), AMD (`h264_amf`), Intel Quick Sync (`h264_qsv`) and VAAPI on Linux (`h264_vaapi`), then falls back to software `libx264`, which works everywhere but is slower. `npm run doctor` shows what your ffmpeg offers.

## Quick start

First get the code:

```
git clone https://github.com/sofacrew/sofacrew.git
cd sofacrew
```

**With Docker** (recommended on Linux, a NAS or a server):

```
cp .env.example .env          # set SOFACREW_MEDIA to the folder with your videos
docker compose up -d
```

There is no ready-made image: the first start builds it on your machine, which takes a few minutes. Then open <http://localhost:8080>. On the first start Sofacrew generates a strong host password and saves it in the config volume: read it with `docker compose exec sofacrew cat config/config.json` (or set `SOFACREW_HOST_PASSWORD` in `.env` before starting). Inside Docker, encoding uses the software encoder, which works everywhere; to use a GPU on Linux see the comments in `compose.yaml`.

**Without Docker:**

```
./start.sh        # Linux and macOS (on Windows: double-click start.bat)
```

The first time, the script installs the dependencies and runs the doctor (below). You can also do it by hand: `npm install`, then `npm start`. Then open <http://localhost:8080>. On the first start Sofacrew generates a strong host password and saves it in `config/config.json` (field `hostPassword`): open that file to read it, or put your own password there.

Leave the terminal open while you watch: closing it stops Sofacrew.

**Check your setup** with `npm run doctor`: it checks Node.js, ffmpeg, which video encoders really work on your machine, the folders, free disk space, the port and the password settings, and tells you what to fix. Its report contains no password or token, so you can paste it in an issue.

## Using it

1. **Add videos.** Drop files into `media/` (`.mkv`, `.mp4`, `.mov`, `.avi`, `.webm`; sub-folders are fine). They appear in the console right away, marked *not encoded*.
2. **Transcode.** Press `Encode` on a file, `Encode the new ones`, or `Transcode everything`. Nothing is transcoded by itself: you decide what and when. Progress is shown live and a job can be cancelled.
3. **Create a room.** Press `Create a room` on a ready file, or use the purple `Playlist` button to tick episodes (from several series if you like), order them with the arrows, and let the room chain them. Sofacrew copies a ready-to-paste invitation to your clipboard: `Come watch Moonfall S01E07 with me on Sofacrew: <link>`. If the first episode was already started, the room resumes where you left off.
4. **Complete encoded episodes.** `Complete` adds timeline previews and chapters that are missing, without re-encoding.
5. **Add episodes to a running room** (*Active rooms* tab): same dialog as the playlist, episodes already in the room are greyed out, and you choose `At the end of the room` or `Right after the current episode`. Playback is never interrupted.
6. **Keep control of a room**: every viewer has a `Kick` button, and `Lock` stops any newcomer from getting in (`Unlock` reopens it). Viewers who were in the room *when you lock* stay admitted even if they reconnect. Lock once everyone is there.
7. **Close a room**: viewers still inside are told that the host closed it, and their page stops trying to reconnect.

The console groups files by series. A file dropped less than 3 days ago and not watched yet shows **NEW**; an episode watched (marked by hand, or when a room reached 90% of it) is greyed out. `Free the cache of watched` deletes the transcoded cache of a series' watched episodes; source files are never touched.

In the player: hover the timeline for a preview of that moment, chapters, `Skip intro`, next episode with an 8-second countdown (cancellable for the whole room), and a room log on the right (arrivals, pauses, jumps) with the name each viewer chose.

**About kicking and locking.** Sofacrew has no accounts: a viewer is recognised by a random key kept in their browser. Kicking blocks that key; someone determined can clear their browser storage and come back with the same link. **Locking is the real barrier** (an unknown key is refused); kicking handles the common case of a guest you want gone. The room link is deliberately never changed mid-session, because that would cut everyone's playback.

### Profile: name, border, icon

The badge at the top of the page opens a small window: your name, a **border colour** (8 choices, or *Auto*), and an **icon** instead of the default two letters (128 generic icons in four categories). You can also use **your own image**: it is shrunk to 96 px in your browser, re-checked by the server, kept in memory only for the life of the room, and shown only to that room's viewers. The choice is stored in your browser; there are no accounts. The server only accepts identifiers from the fixed lists in `client/js/profile.js`, never a free value. Sofacrew ships no existing characters; if you pick an image of your own, it is your file and your responsibility.

### Keyboard shortcuts

They work everywhere on the page except in the name field, and never take a combination with Ctrl, Alt or Cmd.

| Key | Action |
|---|---|
| `Space` or `K` | Play / pause |
| `←` / `→` | Back / forward 5 s |
| `J` / `L` | Back / forward 10 s |
| `↑` / `↓` | Volume +5% / −5% (per viewer) |
| `M` | Mute / unmute |
| `F` | Fullscreen |
| `C` | Subtitles on / off (puts back the last chosen track) |
| `T` | Player size (compact, large, full window) |
| `N` | Next episode |
| `0` to `9` | Jump to 0%, 10%, ... 90% of the episode |

Jumps, percentages, play and next episode are shared with the room like any other action; volume, mute, subtitles and size stay local. Keys are read from what they type, so AZERTY and other layouts work; keypad arrows work with Num Lock off.

## Configuration

Sofacrew works without any configuration file. To change something, copy the example and edit it:

```
cp config/config.example.json config/config.json     # on Windows: copy config\config.example.json config\config.json
```

The **host password** protects the console. If you set none, a random one is generated on the first start and saved in `config/config.json`. To choose your own, put it in that file (`"hostPassword"`) or in the `SOFACREW_HOST_PASSWORD` environment variable, with at least 12 characters. The password is never printed in the logs, and there is no default password.

Folders and settings can also come from environment variables, which win over the file: `SOFACREW_MEDIA_DIR`, `SOFACREW_CACHE_DIR`, `SOFACREW_DATA_DIR`, `SOFACREW_POSTERS_DIR`, `SOFACREW_HOST_PASSWORD`, `SOFACREW_PORT`, `SOFACREW_HOST`. Two more matter in special setups: `SOFACREW_TRUST_PROXY` (which proxy may report the visitor's address, `loopback` by default) and `SOFACREW_VAAPI_DEVICE` (the VAAPI render node on Linux, `/dev/dri/renderD128` by default). The tests use these variables to start a real server on temporary folders.

The provided `compose.yaml` sets `SOFACREW_TRUST_PROXY` to `loopback, uniquelocal`, because the Caddy proxy is another container on a private network. That is safe as long as the port stays published on `127.0.0.1` (the default there): anyone who could reach that port directly could forge the visitor's address and slip past the lockout after 10 wrong passwords. If you ever publish the port on another address, set `SOFACREW_TRUST_PROXY` to the proxy's own address instead.

By default Sofacrew only listens on `127.0.0.1`. To open it to other machines of your local network without a reverse proxy, set `"host": "0.0.0.0"` (plain HTTP: only on a network you trust).

### Where files go

| Folder | Content | In git |
|---|---|---|
| `media/` | your source video files | no |
| `cache/` | transcoded output (HLS, subtitles, fonts, previews) | no |
| `data/` | your data: watched episodes, resume positions, running rooms (tokens in clear, like the password) | no |
| `posters/` | series posters you put there by hand | no |
| `config/config.json` | your real configuration, with the password | no |

### Series posters

A poster appears next to the title on the player page, in each series header of the console and in the playlist dialog. Sofacrew never goes online to fetch them: put an image in `posters/`, named like the series (`Moonfall.jpg`; case and punctuation are free). An image is never served as it is: it is read, verified (real JPEG, PNG or WebP, 600 KB at most, never an SVG), copied into the cache, and the copy is what gets served. A room token only opens the posters of *its* room.

## Reaching your friends

Locally, <http://localhost:8080> is enough. To watch with people elsewhere, they must be able to reach your server over HTTPS. There are three realistic ways, from simplest to most technical:

1. **A private network (VPN).** Tools such as Tailscale or WireGuard put everyone on a private network; nothing is opened to the internet. This works even behind CGNAT. Guests install the VPN.
2. **Port forwarding with a domain name.** Forward ports 80 and 443 on your router to your machine, point a domain name (a free dynamic-DNS name is fine) at your public IP, and put a reverse proxy with automatic HTTPS in front of Sofacrew. A `Caddyfile` is provided: it reads your name from the `SOFACREW_DOMAIN` environment variable and proxies to `localhost:8080`. With Docker, set `SOFACREW_DOMAIN` in `.env` and run `docker compose --profile public up -d`: it starts Caddy next to Sofacrew, with automatic certificates.
3. **A relay on a small VPS.** If your provider does not give you a public IPv4 address (CGNAT is common on mobile and some fibre connections), a tunnel to a small server that terminates HTTPS is the usual answer. Mind the VPS traffic allowance: this is video.

Whichever you choose, set a strong host password first: it protects the console. Your guests never need it, only the room link. The **[hosting guide](docs/hosting.md)** walks through each route step by step, with what to check when it does not work. Routers and providers differ a lot, so it is written as best-effort: only the second route has been run for real by the author.

## Security

- The host password only travels in the `x-host-password` header, never in a URL. Failed attempts are limited (10 per IP per 10 minutes, then `429`).
- The console keeps the host password for the life of the browser tab only. Tick *Remember me on this device* to keep it across browser restarts: do that only on a machine you trust, since anyone who can open that browser profile can read it.
- A room token opens the files of its own room's episodes and nothing else; locked rooms and kicked browsers get no page, no media, no poster.
- Inputs are validated at every boundary: WebSocket messages, HTTP requests, and every file path derived from user input (path traversal).
- WebSocket hardening: size and rate limits, ping/pong cleanup of ghost connections, a malformed frame cannot stop the server.
- Errors answer with a generic JSON, never a stack trace. No secret is written to the logs.
- Destructive actions (deleting a cache, force-closing a room, kicking a viewer) are logged.

Found something? Please report it privately rather than in a public issue: see [SECURITY.md](SECURITY.md).

## Known limits

- A server restart does not kill rooms (they are saved in `data/rooms.json`): links stay valid and pages reconnect by themselves, but playback resumes **paused**. A room left empty for more than 15 minutes is deleted.
- One video quality, no adaptive bitrate: a connection that is too slow buffers instead of lowering quality.
- Image-based subtitles (PGS/VobSub) are ignored; only text subtitles (ASS/SRT) are extracted.
- Safari/iOS plays HLS natively: video and subtitles are expected to work, but the audio-track picker for that path has never been tested on a real device.
- Mobile is not a priority: the room panel (log, episodes) disappears under 900 px wide and nothing was done specifically for touch.
- Hardware encoding (NVIDIA, AMD, Intel Quick Sync, VAAPI on Linux) is detected by a real test encode, but only AMD has been run on real hardware so far; the others are untested. If none works, Sofacrew falls back to the slower software encoder.
- Real videos have only been played on Windows so far. The test suite also passes on Linux (Debian, with Node 20 and 24) and the Docker image was built and run on Docker Desktop; macOS and most graphics cards are untested.

## Tests

`npm test` runs the Vitest suite, including a smoke test that starts a **real** server on temporary folders (authentication, per-IP lock, paths, room tokens, errors without a call stack, startup cleanup, rooms surviving a restart). Transcoding and playback can only be verified by a real run on a real video file, which `tools/docker-smoke.sh` does for the Docker image (a synthetic video, a real encode, the playlists, the token checks). Continuous integration runs the suite on Linux, Windows and macOS, the Docker check, CodeQL and a dependency audit.

## Contributing and help

- [CONTRIBUTING.md](CONTRIBUTING.md): how to set up, the rules of the code, what fits the project.
- [SUPPORT.md](SUPPORT.md): how to get help (start with `npm run doctor`).
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [SECURITY.md](SECURITY.md), [CHANGELOG.md](CHANGELOG.md).

## About this project

Sofacrew was designed and directed by its author and written with the help of an AI assistant (Claude, by Anthropic). Everything was reviewed and exercised rather than trusted: the test suite, runs on real video files, and mutation checks (deliberately breaking a safeguard to see that a test fails). That does not make it flawless, which is why the status above says *early*.

It is maintained when time allows. Bug reports with reproduction steps are welcome; replies may be slow.

## License

Sofacrew is released under the [MIT licence](LICENSE). It relies on third-party packages whose licences are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). One thing worth knowing: the subtitle renderer (JASSUB) is LGPL and contains a GPL-3.0 polyfill, and it is served unmodified to your viewers' browsers next to Sofacrew's own MIT scripts. For running Sofacrew with your friends this changes nothing; if you redistribute a bundle that includes it, read that file.
