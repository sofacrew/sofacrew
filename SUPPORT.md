# Getting help

Sofacrew is a small project **maintained when time allows**. There is no support contract and no guaranteed reply time, but a good report usually gets an answer. Here is the quickest way to get one.

## 1. Run the doctor

```
npm run doctor
```

With Docker: `docker compose exec sofacrew node tools/doctor.js`.

It checks Node.js, ffmpeg, which video encoders really work on your machine, the folders, the free disk space, the port and the password settings, and tells you what to fix. Most setup problems end here. Its report contains no password or token, so you can share it.

## 2. Read the docs

- [README](README.md) (or [en français](README.fr.md)): install, configuration, using the console, known limits.
- [Hosting guide](docs/hosting.md): reaching friends outside your home (VPN, domain and port forwarding, relay on a VPS).

## 3. Open an issue

If it is still not working, [open a bug report](../../issues/new/choose). The form asks for the doctor output, how you run Sofacrew, and the steps to reproduce. **Never paste your host password, a room link (it carries a token) or a config file with a password.** English or French are both fine.

## What is not supported

- **Exposing Sofacrew to the internet** is documented on a best-effort basis: routers, providers and firewalls differ too much for anyone to promise a result. Prefer a VPN if you are unsure.
- **Where your videos come from.** Sofacrew plays files you have the right to share with the friends you invite. It is not a public streaming service and will not be extended into one.
- **Machines nobody has tested.** The test suite runs on Linux and Windows and the Docker image on Docker Desktop; Macs and most graphics cards are untested. Reports from those machines are welcome and are how that improves.

## Security problems

Do not open a public issue. Follow [SECURITY.md](SECURITY.md).
