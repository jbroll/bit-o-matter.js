# Deployment on listener

The service runs on `listener` (192.168.1.166) as an enabled systemd user
unit. Generic operation is documented in `README.md` and `SERVICE.md`; this
file records host-specific layout only.

## Host layout

| Path | Holds |
|---|---|
| `~/src/bit-o-matter.js` | Main checkout, `main` branch |
| `~/src/bit-o-matter-tuya` | Worktree of the same repo, detached at `origin/main`; the service `WorkingDirectory` |
| `~/.matter-cli/devices.json` | Device registry; source of truth for the table below |
| `~/.matter-cli/node0/` | Matter fabric and node credentials |
| `~/.matter-cli/wifi.json` | Saved Wi-Fi credentials |
| `~/.config/bit-o-matter/secret.env` | Tuya local keys (`0600`, pointed at by `TUYA_SECRETS`); never in the repo |

The unit file is `~/.config/systemd/user/bit-o-matter.service`:
`WorkingDirectory=%h/src/bit-o-matter-tuya`, `TUYA_SECRETS` and `PORT=3000`
in `Environment`, `ExecStart=/usr/bin/node server.js`, restart on failure.

```bash
systemctl --user status bit-o-matter.service
systemctl --user restart bit-o-matter.service
journalctl --user -u bit-o-matter.service
```

## Devices

Snapshot of `~/.matter-cli/devices.json` at deployment time. If this table
and the registry disagree, the registry wins.

| Name | Driver | Detail |
|---|---|---|
| `plug1` | Matter | `peer9`, endpoint 1, on/off plug |
| `plug2` | Matter | `peer12`, endpoint 1, on/off plug |
| `plug3` | Matter | `peer13`, endpoint 1, on/off plug |
| `seed-switch-1`..`4` | Tuya | `192.168.1.247`, version 3.5, DPs 1-4, device `eb256d820542a3101e5qcp` |
| `4-433-2-1`..`4` | Tuya | `192.168.1.245`, version 3.4, DPs 1-4, device `eb65a10f86c07c2debegbt` |

Reserve the Tuya switch addresses in the router; there is no subnet
discovery, so a changed lease means editing the registry.

## Updating

1. Land the change on a development machine (`land <branch>` pushes `main`).
2. On `listener`, fetch in both checkouts.
3. Main checkout: `git merge --ff-only origin/main`.
4. Service worktree: discard lockfile drift
   (`git checkout -- package-lock.json`), then
   `git reset --hard origin/main`.
5. If `package.json` or `package-lock.json` changed, run `npm install` in
   the service checkout so the postinstall patches apply to `node_modules`.
6. `systemctl --user restart bit-o-matter.service`. Boot takes several
   seconds while the controller starts; wait for the "listening" line in
   the journal before probing.
7. Verify: `curl localhost:3000/` and `curl localhost:3000/things`.

## Host prerequisites

- The `node` binary carries `cap_net_raw+eip,cap_net_admin+eip` for BLE
  commissioning.
- `lib/bt-guard.js` restores Bluetooth `connectable` with
  `sudo btmgmt connectable on` after BLE operations.
