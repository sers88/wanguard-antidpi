# wanguard-antidpi

**DPI bypass for OpenWrt routers that use mihomo.** Some networks slow down
or block sites by inspecting the start of each TLS or QUIC connection. This
add-on runs the [zapret2](https://github.com/bol-van/zapret2) `nfqws2`
engine on the router and slightly reshapes those first packets so the
inspection no longer matches, while the site itself sees a normal
connection.

It is a companion to [wanguard](https://github.com/sers88/wanguard) and is
built around one rule: **only traffic that DPI can still see is touched.**
Connections that already leave through your encrypted proxy tunnel are never
modified.

## What it processes

- **mihomo DIRECT traffic.** mihomo marks all of its outgoing connections;
  the add-on's nft table sends the DIRECT ones (not the tunnel) to the
  engine. This is the default scope.
- **LAN device groups (optional).** Address ranges whose forwarded traffic
  should be processed too, for devices that do not go through mihomo.
- **The router's own traffic (optional, off by default).** For downloads
  the router makes itself (package feeds, list updates).

Only the first packets of each connection on port 443 enter the queue
(TCP 1-20, QUIC 1-5), so throughput is not affected. The tunnel server
addresses are excluded both in nft and in the engine.

## Features

- **Safe default.** The engine ships in a no-op state: nothing is changed
  until you configure a strategy. What works depends on the network you
  are behind, so strategies are chosen per router.
- **Strategy profiles** with a preset library, your own saved strategies,
  import/export.
- **Whitelist mode:** process only the domains you list (by SNI), from UCI,
  files or a downloaded list. Or blanket mode: everything in scope.
- **Policies:** match a domain list and protocols, then apply a specific
  profile or pass the traffic unmodified. First match wins.
- **Tunnel protection:** the proxy tunnel's servers are resolved and
  excluded automatically and refreshed by cron.
- **Domain check and fix wizard:** measure a site with and without the
  current strategy, get a verdict and one-click fixes.
- **LuCI page** (Network -> WAN Guard -> Anti-DPI): status in plain words,
  profiles, policies, domain lists, sources, tunnel protection, tests and
  logs. Everything is also available from the `wanguard-antidpi` CLI.
- **Reversible.** Own nft table, own marks and queue; the wanguard and fw4
  tables and `ip rule` are never written. The only foreign edits are one
  line in the mihomo config and one cron line, both removable.

## Installation

Requires OpenWrt 24.10+ or 25.x with apk, mihomo as the proxy core, nftables
(fw4), ucode, and the NFQUEUE kernel modules (`kmod-nft-queue`,
`kmod-nfnetlink-queue`, pulled in as dependencies).

```sh
# 1. trust the feed key
curl -o /etc/apk/keys/wanguard-antidpi.pem \
  https://raw.githubusercontent.com/sers88/wanguard-antidpi/feed/keys/wanguard-antidpi.pem

# 2. add the feed for the router's architecture
echo "https://raw.githubusercontent.com/sers88/wanguard-antidpi/feed/packages/$(head -n 1 /etc/apk/arch)/packages.adb" \
  >> /etc/apk/repositories.d/customfeeds.list

# 3. install (the LuCI app is optional)
apk update
apk add wanguard-antidpi luci-app-wanguard-antidpi
```

The core package carries the static upstream `nfqws2` for your CPU family;
x86_64 is tested live in CI, aarch64 and armv7 install-tested under qemu, and
most other OpenWrt architectures are published. The full list, install
combinations with or without wanguard, and feed caching notes are in the
[guide](docs/GUIDE.md#architectures-and-install-combinations).

## Getting started

1. **Tell it about your tunnel.** Add the hostname(s) of your proxy
   servers so they are never processed:

   ```
   config tunnel 'tunnel'
   	list tunnel_hosts 'cdn.tunnel-provider.example'
   ```

2. **Start the service.** It links itself to mihomo (adds the
   `routing-mark` line with a backup and validation) and loads its rules:

   ```sh
   /etc/init.d/wanguard-antidpi enable && /etc/init.d/wanguard-antidpi start
   wanguard-antidpi status
   ```

3. **Pick a strategy.** In LuCI open Profiles, apply a preset, then use
   Tests & Logs -> Check a domain on a site that does not open. The
   methodology for finding a strategy for your network (including
   blockcheck2) is in [Tuning desync strategies](docs/GUIDE.md#tuning-desync-strategies).

4. **Narrow it down (recommended).** Switch to whitelist mode and list the
   domains that need it, so everything else is left alone.

## Rollback

```sh
/etc/init.d/wanguard-antidpi stop && /etc/init.d/wanguard-antidpi disable
wanguard-antidpi mark-remove      # restore the mihomo config, drop the mark
apk del luci-app-wanguard-antidpi wanguard-antidpi
```

Stopping flushes the nft table and removes the cron line. `mark-remove`
restores the mihomo config from the install-time backup, so run it before
`apk del` if you want the config back; note it also reverts mihomo edits
made since. Details: [Rollback](docs/GUIDE.md#rollback).

## Compatibility with wanguard

The two projects ship from separate feeds and have no versioned dependency
on each other; with both LuCI apps installed the Anti-DPI page appears as a
tab of WAN Guard. The menu contract is checked in CI against wanguard tags.
Last combination verified together:

| wanguard-antidpi | luci-app-wanguard-antidpi | wanguard | luci-app-wanguard |
|---|---|---|---|
| 1.0.9-r3 | 1.0.9-r3 | 1.9.10-r1 | 1.9.10-r1 |

## Documentation

- [Guide](docs/GUIDE.md) - scope and constants, LuCI page, tuning,
  whitelist, policies, LAN sources, router-local traffic, operations,
  development and the test matrix.
- [Architecture](docs/ARCHITECTURE.md) - design decisions and frozen
  contracts.
- [Contributing](CONTRIBUTING.md) - cross-package contracts and release
  flow.

Strategies that work are specific to each network, so this repository
documents methodology and generic examples only - no provider names,
addresses or measurements from a particular installation.

## License

This repository's code is [MIT](LICENSE). The upstream zapret2 engine does
not declare a license; its binary and lua strategies are redistributed
unmodified, pinned by sha256.
