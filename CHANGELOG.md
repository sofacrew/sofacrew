# Changelog

All notable changes to Sofacrew are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Sofacrew is in its 0.x phase: anything can still change.

## [Unreleased]

First public version.

### Watching together
- Rooms with synchronised play, pause and seek; guests need only a link (a token per room, no account).
- Playlists that chain episodes of one or several series, with a countdown to the next episode; episodes can be added to a running room.
- Resume where you left off; a room survives a server restart (it comes back paused); viewers are told when the host closes the room.
- Viewer profiles (name, border colour, one of 128 icons or your own image), a room log, keyboard shortcuts.

### Playback
- Videos are transcoded once, ahead of time, to HLS (H.264, fMP4); nothing is transcoded while people watch.
- One HLS rendition per source audio track, switchable during playback.
- ASS subtitles with their original styling and embedded fonts (JASSUB), each viewer choosing their own track; chapters, "Skip intro", timeline previews.
- Hardware encoding with NVENC, AMF, Quick Sync or VAAPI (detected by a real test encode), software x264 otherwise.

### Host console
- Library arranged by series with new/watched tracking, encode queue with progress and cancel, cache cleanup of watched episodes.
- Lock a room, kick a viewer, close a room.

### Security and operations
- Host password generated on first start (there is no default password), brute-force lockout, per-room tokens, validated inputs and paths, hardened HTTP and WebSocket layers.
- `npm run doctor` checks the setup and prints a report that is safe to share.
- Docker image (non-root, read-only filesystem) and `compose.yaml`, with an optional Caddy profile for automatic HTTPS.
- English and French interface and documentation.
- Continuous integration: tests on Linux, Windows and macOS, a Docker end-to-end check, CodeQL, dependency audit, third-party licence notices.
