# Reaching your friends

[Français](hosting.fr.md)

Sofacrew runs on one machine, the **host**. For a friend to watch, their browser must be able to reach it. This guide helps you pick a way, then walks through it.

> **What has been tested.** Route A (domain name, port forwarding, Caddy) was run for real by the author, with three viewers, two of them on mobile data. Routes B (VPN) and C (relay on a VPS) follow standard practice but have **not** been run by the author. Routers, providers and firewalls differ a lot: expect to adapt.

## Which route?

| Your situation | Route |
|---|---|
| Everybody is on your home network | [Local network](#on-your-local-network) |
| Your friends are elsewhere, you can change your router's settings, and you have a public IP address | [A: domain name and port forwarding](#route-a-domain-name-and-port-forwarding) |
| Your friends are elsewhere and you prefer to open nothing to the internet (or you have no public IP) | [B: a VPN](#route-b-a-vpn) (friends install an app) |
| You have no public IP (CGNAT) and friends should install nothing | [C: a relay on a VPS](#route-c-a-relay-on-a-vps) |

**Do I have a public IP address?** Compare the "WAN" or "Internet" address shown in your router with what a "what is my IP" website shows. If they differ, or if your router shows an address starting with `100.64` to `100.127`, your provider shares one address between several customers (CGNAT) and you cannot use route A. IPv6 can sometimes get around it when everybody has it, but that is not covered here.

Whichever route you choose:

- Set a strong **host password** first (the console is behind it). Your guests never need it, only the room link.
- Never open Sofacrew's own port (8080) to the internet. It speaks plain HTTP. Only a reverse proxy with HTTPS, or a VPN, should be reachable from outside.
- **Test from outside before the evening**: open the address on a phone using mobile data, not your home wifi.
- In the console, lock the room once everyone is in (see the README).

## On your local network

By default Sofacrew only listens on `127.0.0.1` (this machine). To let other devices of your home network in, set `"host": "0.0.0.0"` in `config/config.json` (or `SOFACREW_HOST=0.0.0.0`) and open `http://<the host's address>:8080` from the other device. This is plain HTTP: only do it on a network you trust. With Docker, the compose file publishes the port on `127.0.0.1` only; change `127.0.0.1:` in its `ports` line to the host's LAN address.

## Route A: domain name and port forwarding

You need: a domain name that points to your public IP address, two ports forwarded to the host, and a reverse proxy that provides HTTPS (Caddy, with automatic certificates from Let's Encrypt).

1. **Give the host a fixed local address.** In your router, reserve an address for the machine (a "DHCP reservation"). Pitfall: the reservation only applies at the machine's next lease renewal. Renew it (on Windows `ipconfig /release` then `ipconfig /renew`, or reboot) before you create the forwarding rule, otherwise the rule points to the old address.
2. **Forward TCP ports 80 and 443** from the router to that address. Port 443 carries the video; port 80 is used to obtain the certificate and to redirect to HTTPS. Do not forward 8080.
3. **Get a name** that points to your public IP address. A free dynamic-DNS name works (DuckDNS, No-IP and others). If your address changes from time to time, the name must be updated when it does: many routers can do it themselves, or a small client on the host.
4. **Start Sofacrew with Caddy.**
   - With Docker: put `SOFACREW_DOMAIN=your.name.example` in `.env`, then `docker compose --profile public up -d`. Caddy starts next to Sofacrew and gets the certificate by itself.
   - Without Docker: install [Caddy](https://caddyserver.com/docs/install), then run `SOFACREW_DOMAIN=your.name.example caddy run --config Caddyfile` in the Sofacrew folder (on Windows, set the variable first with `set SOFACREW_DOMAIN=your.name.example`). The provided `Caddyfile` sends everything to Sofacrew on `localhost:8080`.
5. **Check it** from a phone on mobile data: `https://your.name.example` must show the console login. The first request can take a few seconds while the certificate is issued.

If it does not work:

- *The browser times out*: a port is not forwarded, a second router (double NAT) sits in between, your provider blocks inbound 80 or 443 (some do on home plans), or you are behind CGNAT.
- *The certificate is refused*: the name does not point to your public address yet, or port 80 does not reach Caddy. Look at Caddy's log.
- *Works from the phone but not from your own computer*: some routers do not loop a request for their own public address back inside. Use `http://localhost:8080` on the host itself.
- *Something else already uses port 80 or 443 on the host* (another web server): stop it, or run Caddy on another machine.

## Route B: a VPN

A VPN such as [Tailscale](https://tailscale.com), WireGuard or ZeroTier puts the host and your friends on one private network. Nothing is opened on your router, it works behind CGNAT, and the traffic is encrypted by the VPN. The price: **every friend installs the VPN app and joins your network.**

1. Install the VPN on the host and on each friend's device, and join the same network (the VPN's documentation explains how to invite people).
2. Make Sofacrew listen on the VPN: `"host": "0.0.0.0"` (or the host's VPN address) in `config/config.json`.
   - With Docker, change the `ports` line of `compose.yaml` to publish on the VPN address, for example `"100.64.0.10:8080:8080"` (use the host's real VPN address), and set `SOFACREW_TRUST_PROXY: "loopback"` instead of `loopback, uniquelocal`. The lockout counter of the host password is then shared by everybody on the VPN: someone typing 10 wrong passwords blocks the console for 10 minutes (room links keep working).
3. Friends open `http://<the host's VPN address>:8080/room/...` with the room link you give them (replace the address in the link if the console shows `localhost`).

Plain HTTP inside the VPN is fine since the VPN encrypts it. On a plain-HTTP address that is not `localhost`, browsers do disable a few features, such as the console's copy-to-clipboard button (the console then shows the text so that you can copy it by hand). Some VPNs can give you an HTTPS name: check their documentation.

## Route C: a relay on a VPS

If you have no public address and friends should install nothing, rent a small server (a VPS) that has one. It terminates HTTPS and forwards to your home machine through a tunnel that your machine opens.

1. **VPS**: any small Linux server will do. Point a domain name at its address. Install Caddy there with a `Caddyfile` such as:
   ```
   your.name.example {
       reverse_proxy 127.0.0.1:8080
   }
   ```
2. **Tunnel from the host to the VPS**: the simplest is an SSH reverse tunnel, opened from your home machine:
   ```
   ssh -N -R 127.0.0.1:8080:localhost:8080 user@your-vps
   ```
   Now port 8080 of the VPS (only on its loopback) leads to Sofacrew at home. Keep it alive with `autossh` or a service that restarts it. WireGuard is a good alternative.
3. Sofacrew sees the VPS as its proxy. If the tunnel arrives on the loopback of the host (as above), the default `SOFACREW_TRUST_PROXY=loopback` is right.

Two warnings. A relay solves the *address*, not the *bandwidth*: every viewer's video still travels from your home upload to the VPS, so your upload speed and the VPS traffic allowance matter (count a few megabits per second per viewer for 1080p, more for a high-bitrate source). And some "free tunnel" services forbid sustained video in their terms: read them before relying on one.

## Giving your friends the link

In the console, `Create a room` copies a ready-to-paste invitation. The link carries the room's token: anyone who has it can watch that room's episodes and nothing else, so send it only to the people you want. Lock the room once everybody is in, and close it when you are done.
