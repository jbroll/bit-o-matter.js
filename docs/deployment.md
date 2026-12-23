# Deployment

Two hosts run the service. `zerocam` started from a copy of `listener`'s
registry, Matter identity (`node0/`), and Tuya keys, so either can control any
device registered before 2026-12-22 that is on its network.
Their pages link to each other through `SERVICE_NAME` and `SERVICE_LINKS`.

| Host | Name | Address |
|---|---|---|
| `listener` | Home | `http://192.168.1.166:3000` |
| `zerocam` | Spring Cottage | `http://10.42.0.4:3000`, VPN only |

# listener

The service runs on `listener` (192.168.1.166) as an enabled systemd user
unit. Generic operation is documented in `README.md` and `SERVICE.md`; this
file records host-specific layout only.

## Host layout

| Path | Holds |
|---|---|
| `~/src/bit-o-matter.js` | Only checkout, `main` branch; the service `WorkingDirectory` |
| `~/.matter-cli/devices.json` | Device registry; source of truth for the table below |
| `~/.matter-cli/node0/` | Matter fabric and node credentials |
| `~/.matter-cli/wifi.json` | Saved Wi-Fi credentials |
| `~/.config/bit-o-matter/secret.env` | Tuya local keys (`0600`, pointed at by `TUYA_SECRETS`); never in the repo |

The unit file is `~/.config/systemd/user/bit-o-matter.service`:
`WorkingDirectory=%h/src/bit-o-matter.js`, `TUYA_SECRETS`, `PORT=3000`,
`SERVICE_NAME` and `SERVICE_LINKS` in `Environment`, `ExecStart=/usr/bin/node server.js`, restart on failure.

The service has no authentication and binds all interfaces, so port 3000
answers on every LAN address of this host. Keep it on the trusted LAN.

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
| `plug0` | Matter | `peer15`, endpoint 1, on/off plug |
| `plug1` | Matter | `peer9`, endpoint 1, on/off plug |
| `plug2` | Matter | `peer12`, endpoint 1, on/off plug |
| `plug3` | Matter | `peer13`, endpoint 1, on/off plug |
| `seed-switch-1`..`4` | Tuya | `192.168.1.247`, version 3.5, DPs 1-4, device `eb256d820542a3101e5qcp` |
| `4-433-2-1`..`4` | Tuya | `192.168.1.245`, version 3.4, DPs 1-4, device `eb65a10f86c07c2debegbt` |

The service updates a Tuya switch's address in the registry when it changes.

## Updating

1. Land the change on a development machine (`land <branch>` pushes `main`).
2. On `listener`, in `~/src/bit-o-matter.js`: `git fetch origin`, then
   `git merge --ff-only origin/main`.
3. If `package.json` or `package-lock.json` changed, run `npm install` so
   the postinstall patches apply to `node_modules`.
4. `systemctl --user restart bit-o-matter.service`. Boot takes several
   seconds while the controller starts; wait for the "listening" line in
   the journal before probing.
5. Verify: `curl localhost:3000/info` (service info) and `curl localhost:3000/things`.

## Pairing

Pair through the TP-Link UB500 USB adapter (`hci1`, Realtek RTL8761BU),
not the onboard Bluetooth (`hci0`). Stop the service first, since it holds
the storage lock, and start it again afterward so it subscribes to the new
device:

```bash
systemctl --user stop bit-o-matter.service
NOBLE_HCI_DEVICE_ID=1 bit pair <name> <manual-code>
systemctl --user start bit-o-matter.service
```

The onboard controller (Cypress, on the same chip as `wlan0`) finds
devices but cannot hold an LE connection: every attempt drops with HCI
status `0x3E` (Connection Failed to be Established), even with noble in
exclusive user-channel mode. Wi-Fi coexistence on the shared radio is the
likely cause; it is untested because `wlan0` is the host's only link to
192.168.1.x.

If `btmgmt --index 1 power on` fails or noble reports the adapter
unsupported, `hci1` is soft-blocked: check `/sys/class/rfkill/*/name` for
`hci1` and write `0` to that entry's `soft` file.

## Host prerequisites

- The `node` binary carries `cap_net_raw+eip,cap_net_admin+eip` for BLE
  commissioning.
- The TP-Link UB500 adapter is plugged in and shows as `hci1` in
  `btmgmt info`. Its firmware is `rtl_bt/rtl8761bu_fw.bin`.
- `lib/bt-guard.js` restores Bluetooth `connectable` with
  `sudo btmgmt connectable on` after BLE operations.

# zerocam

Raspberry Pi Zero 2 W, Debian 13, for the plugs on the `springcottage` Wi-Fi.
Same checkout path, unit path, and update steps as `listener`, with
`npm ci` in place of `npm install`. The unit runs
node with `--optimize-for-size --max-semi-space-size=1` to save memory.

- **Wi-Fi**: NetworkManager profiles `springcottage` and `lucky7` (home).
- **VPN**: `wg-quick@wg0`, address 10.42.0.4, dials `gpu` at
  `symon.rkroll.com:51820`. The key is `/etc/wireguard/zerocam.key`.
  `wg-reresolve.timer` looks the name up again when the handshake is stale.
- **Host firewall**: `/etc/nftables.conf` accepts port 3000 on `wg0` only.
  On `wlan0` it accepts UDP 5353 and 5540 (Matter) and 6667 (Tuya
  announcements).
- **Isolation**: `/usr/local/sbin/gpu-firewall-apply` on `gpu` lets the laptop
  (10.42.0.2) and tablet (10.42.0.3) reach ports 22 and 3000 on `zerocam`, and
  drops every connection `zerocam` opens over the VPN.

The copy is not kept in sync. A device paired, renamed, or removed on one host
does not change on the other, and pairing on both hosts gives different
devices the same peer id. Pair new Matter devices on `listener`, then stop both
services and copy `node0/` (without `matter.pid` and `matter.lock`) and
`devices.json` across. That overwrites changes made on `zerocam`. Schedules are
left out of the copy: set them on the host at the device's site.

Moving a device keeps its registration but not its Wi-Fi. It must be able to
join the new site's network. Its address there is picked up automatically.
