# bit-o-matter

A minimal, scriptable smart home controller for Linux. Pair and control Matter devices, and drive Tuya Wi-Fi relays over the LAN, from the command line or a REST service.

Matter support is built on [matter.js](https://github.com/matter-js/matter.js); the Tuya driver speaks the local protocol directly with no extra dependencies. Designed for headless use on a Raspberry Pi or similar.

## Install

```bash
git clone git@github.com:jbroll/bit-o-matter.js.git
cd bit-o-matter.js
npm install
```

Link the `bit` command and, for the service, `bit-server`:

```bash
ln -s $(pwd)/bit-o-matter.js ~/bin/bit
ln -s $(pwd)/server.js ~/bin/bit-server
chmod +x bit-o-matter.js server.js
```

### BLE Setup (Linux)

Node needs raw HCI access for Bluetooth commissioning:

```bash
sudo setcap 'cap_net_raw+eip cap_net_admin+eip' $(readlink -f $(which node))
```

## Usage

### Save Wi-Fi credentials

```
bit wifi <ssid> <password>
bit wifi                          # list saved networks
```

Credentials are stored in `~/.matter-cli/wifi.json` and used automatically during pairing.

### Pair a device

```
bit pair                          # scan QR code via browser
bit pair kitchen                  # scan QR, pre-fill device name
bit pair kitchen 0387-951-7925    # 11-digit manual pairing code
bit pair kitchen 12345678 3840    # explicit passcode + discriminator
bit pair kitchen 12345678 3840 myssid mypass   # explicit, with Wi-Fi credentials
```

Pairing uses BLE to commission the device onto your Wi-Fi network. The browser-based flow opens a local page with a camera QR scanner.

Stop `bit-server` before pairing: it holds the lock on `~/.matter-cli`, and `bit pair` fails with `Storage is locked by another process`. Restart it afterward so it subscribes to the new device.

Pairing uses `hci0` by default. To use another adapter, set `NOBLE_HCI_DEVICE_ID` to its index from `btmgmt info`:

```
NOBLE_HCI_DEVICE_ID=1 bit pair kitchen 0387-951-7925
```

Use this when the default controller finds the device but every connection drops with HCI status `0x3E`, as the Raspberry Pi 5 onboard controller does. `bit pair --verbose` shows the per-try errors.

### Control devices

```
bit on <name>
bit off <name>
```

Matter devices and Tuya gangs are addressed the same way, by registry name. The CLI exposes `on`/`off` only. Brightness and the read-only color properties are available through the service; see [SERVICE.md](SERVICE.md).

### Tuya switches

A Tuya Wi-Fi relay gang is a registry entry in `~/.matter-cli/devices.json`:

```json
"4-433-2-1": { "driver": "tuya", "deviceId": "<tuya device id>", "ip": "192.168.1.245", "version": "3.4", "dp": 1 }
```

An absent `driver` means `matter`, so existing entries keep working. `dp` is the datapoint for that gang; DPs 1-4 are the gangs on the supported switches, and v1 exposes only `on`.

Local keys live in a `secret.env` file outside the checkout, pointed at by `TUYA_SECRETS`:

```bash
export TUYA_SECRETS=/home/me/.config/bit-o-matter/secret.env
mkdir -p "$(dirname "$TUYA_SECRETS")"
touch "$TUYA_SECRETS" && chmod 600 "$TUYA_SECRETS"
```

One block per device:

```
TUYA_DEVICE_1_NAME=<account name>
TUYA_DEVICE_1_ID=<tuya device id, matches the registry deviceId>
TUYA_DEVICE_1_KEY=<16-byte local key>
TUYA_DEVICE_1_IP=<lan ip>
TUYA_DEVICE_1_VERSION=<3.4 or 3.5>
```

Without `TUYA_SECRETS` the driver falls back to `secret.env` in the repo root, which `.gitignore` covers. Keeping the file outside the checkout is the normal setup: an ignored file is still one `git add -f` away from being committed.

The registry `ip` and `version` win over the same fields in `secret.env` when both are present; the key always comes from `secret.env`. Keys never appear in logs, errors, or the registry. A gang whose device id has no secret block logs the thing id at startup and fails writes with `503 unreachable`.

Reads never dial out: `GET` serves the polled cache, so a switch that has become unreachable keeps answering `200` with the last polled value, which can be stale until the next successful poll. Only writes, the toggle action, and the background poll reach the switch over LAN, and writes answer `503 unreachable` on a LAN timeout or a missing secret. A gang that has never polled has no cached `on` at all, so its named read is `404` until a poll succeeds.

The service follows address changes. Tuya switches broadcast their device id on UDP port 6667, and the service updates `ip` and `version` in the registry for the ids it already knows. It must be on the same LAN as the switch, with that port open in any host firewall. Before an announcement arrives, reads keep reporting the last polled value and writes fail with `503`.

Provisioning a new switch needs its local key, which lives in the Tuya account's cloud data. Run a QR-login key extractor once, outside this service ([tuya-local-key](https://github.com/vineetchoudhary/tuya-local-key) or an equivalent account-login tool; the account-free alternatives replace the key rather than recover it), then append the device block to `secret.env` and one registry entry per gang. Re-pairing a switch is the usual reason to rerun it; a key can also change if the device is reset or re-added.

### Manage devices

```
bit list                          # show paired devices and their driver
bit rename <old> <new>
bit remove <name>                 # decommission and remove (Tuya: unregister only)
```

### Diagnostics

```
bit scan                          # scan BLE for nearby Matter devices
bit pair --verbose                # show matter.js debug logging
```

## Storage

Most state is stored in `~/.matter-cli/`:

| File | Contents |
|------|----------|
| `node0/` | Matter fabric and node credentials. Losing this requires re-pairing all devices. |
| `devices.json` | Friendly name to device mapping: `{id, endpoint}` for Matter, `{driver, deviceId, ip, version, dp}` for Tuya. |
| `wifi.json` | Saved Wi-Fi credentials (mode `0600`). |

Tuya keys are the one thing kept out of this directory: `secret.env` lives outside the checkout, pointed at by `TUYA_SECRETS`. A repo-root `secret.env` is the fallback when the variable is unset.

## Tests

```bash
npm test
```

Uses Node's built-in test runner (`node:test`). No additional dependencies.

## Service

A persistent REST server that keeps a long-lived Matter controller and a state cache for both drivers. Property reads return instantly from cache; writes send the driver command to the device first. Matter changes arrive by subscription, Tuya gangs are polled every 5 seconds, so a change made at the wall or in the Tuya app shows up as an SSE event within a few seconds.

```bash
npm start                         # start on port 3000
PORT=8080 npm start               # custom port
bit-server                        # if linked into ~/bin (see Install above)
```

With more than one service, set `SERVICE_NAME` to label each page and `SERVICE_LINKS` to link them together. See [SERVICE.md](SERVICE.md).

The service has no authentication and binds all interfaces. Run it on a trusted LAN only. Open `http://<host>:3000/` for the web UI: it lists the visible devices, each with a power button that shows its cached state and toggles it, and an eyeball button in the header shows or hides hidden devices. Drag a row by its handle to reorder the list. The page follows the device's light or dark setting, and the gear button can fix it to either. Clicking a device opens a dialogue where you can rename it, with its cached status, the same power button, a hidden toggle, and its daily or weekly schedule, whose entries you can add, edit, and remove. The schedule runs in the listener host's local time and skips missed times. An entry can also follow sunrise or sunset, with an offset and a random factor, once you set a zip code or town with the gear button. The only other HTML page in the project is the browser QR scanner used by `bit pair`, which the CLI serves on `127.0.0.1:8787` for the duration of a pairing.

Quick test:

```bash
curl localhost:3000/things
curl localhost:3000/things/plug1/properties
curl -X PUT localhost:3000/things/plug1/properties/on -d '{"value":true}'
```

Live updates via Server-Sent Events:

```bash
curl localhost:3000/events
```

See [SERVICE.md](SERVICE.md) for full documentation.

## Requirements

- Node.js >= 20.19
- Linux with BlueZ (for BLE commissioning)
- Bluetooth adapter

## License

ISC
