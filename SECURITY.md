# Security policy

Sofacrew is a small project maintained when time allows, but security matters: a Sofacrew server is often reachable from the internet.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem.

Use GitHub's private reporting instead: on the repository page, open the **Security** tab and choose **Report a vulnerability**. Only the maintainer sees the report.

If you cannot use GitHub, write to **sofacrew.project@gmail.com** instead (please put "security" in the subject). Do not include exploit details in a public place.

Helpful details: what you found, how to reproduce it, the Sofacrew version (see `package.json`), and how you run Sofacrew (directly, behind a reverse proxy, in a VPN).

You can expect an acknowledgement within about a week; this is a spare-time project, so a fix may take longer. Credit is given in the release notes if you want it.

## What is in scope

- The host password gate and its brute-force protection.
- Room tokens, locked rooms and kicked browsers (access to pages, media, posters and profile images).
- Path handling on every route that serves files.
- WebSocket handling (malformed or hostile messages).
- Anything that leaks a secret (password, room token) into a URL, a log or a response.

## What is out of scope

- Attacks that need the host password or access to the host machine.
- Kicking is not a security boundary against a determined person (a viewer can clear their browser storage to get a new key); locking a room is. This is documented in the README.
- Problems in a reverse proxy, VPN or router that you set up yourself.

## Supported versions

Only the latest release receives fixes.
