# Contributing to Sofacrew

Thank you for wanting to help. Sofacrew is a small project that is maintained when time allows, so a few rules keep contributions easy to review.

## What fits and what does not

Sofacrew lets people watch **their own video files** together. Improvements to that are welcome: reliability, playback, subtitles, the console, hosting and documentation, other languages, security.

Features that find, fetch, index or share content that is not the host's own (torrent clients, scrapers, catalogues, links to third-party streaming sites) are out of scope. Such pull requests will be declined, however well made.

## Before you start

- For anything bigger than a small fix, **open an issue first** and say what you plan to do. It avoids work that cannot be merged.
- Look at the existing issues, and at the [known limits](README.md#known-limits) in the README.

## Setting up

You need Node.js 20 or later and ffmpeg (`ffprobe` included) on your `PATH`.

```
npm ci
npm test
npm run doctor      # checks Node, ffmpeg, encoders, folders, port
```

To try a change by hand, run a **throwaway server on temporary folders**, never on your real library. Every folder and setting can come from an environment variable:

```
SOFACREW_MEDIA_DIR=/tmp/sofacrew/media SOFACREW_CACHE_DIR=/tmp/sofacrew/cache \
SOFACREW_DATA_DIR=/tmp/sofacrew/data SOFACREW_PORT=8099 \
SOFACREW_HOST_PASSWORD=some-test-password node server/index.js
```

The test suite works the same way: its smoke test starts a **real** server on temporary folders.

## Rules of the code

- **English everywhere in the repository**: code, comments, test titles, log messages. French lives only in `client/js/locales/fr.js`, `client/js/locales/fr.server.js` and `README.fr.md`.
- **Interface text goes through `t()`** with its key in both `en.js` and `fr.js` (a test fails otherwise). Sentences sent by the server are English and are translated on the page by `fr.server.js`.
- **One entry point per external program.** Every call to ffmpeg goes through `server/transcode/ffmpegWrapper.js`, every transcoding request through `server/transcode/transcodeQueue.js`. Never a `spawn` elsewhere.
- **Security is not negotiable.** No secret in the code or in the logs (not even in a `console.log`). Validate every input at the boundary: WebSocket messages, HTTP requests, and above all every file path derived from user input (path traversal). Every WebSocket connection has an `'error'` listener, every async Express handler goes through `asyncHandler`, a route error answers a generic JSON and never a stack trace. Destructive actions are logged.
- **Nothing is transcoded on the fly** while people watch, and nothing is transcoded without the host asking for it.

## Tests

- Pure logic (room state, sync protocol, parsing) is covered by Vitest tests.
- A behaviour change needs a test, and the test must **fail when the code is broken**: break the code on purpose once and check. That is the habit behind most of the suite.
- Transcoding and playback only count as working after a **real run on a real video**. Say in the pull request what you ran it on.
- Tests never touch a real library or cache: use the `SOFACREW_*_DIR` variables.

## Commits and pull requests

- One pull request, one coherent change. A short commit message in the imperative that says **what** changes ("Add X", "Fix Y when Z").
- Fill in the pull request template.
- If you changed the dependencies, run `npm run notices` and commit the updated `THIRD_PARTY_NOTICES.md` (a test checks it). Read the licence of anything new: a copyleft one needs a note in `tools/third-party-notices.js`.

## Using an AI assistant

Fine, as this project itself was written with one (see the README). You stay responsible for what you submit: read it, run it, and be able to explain it. Pull requests that look generated and unchecked will be closed.

## Licence

By contributing you agree that your contribution is released under the project's [MIT licence](LICENSE).

## Conduct

Be kind and assume good faith. See the [code of conduct](CODE_OF_CONDUCT.md). To report a vulnerability, follow [SECURITY.md](SECURITY.md), not a public issue.
