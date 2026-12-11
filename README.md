# bit-o-matter

A minimal, scriptable smart home controller for Linux. Pair and control Matter devices, and drive Tuya Wi-Fi relays over the LAN, from the command line or a REST service.

Matter support is built on [matter.js](https://github.com/matter-js/matter.js); the Tuya driver speaks the local protocol directly with no extra dependencies. Designed for headless use on a Raspberry Pi or similar.

## Install

```bash
git clone git@github.com:jbroll/bit-o-matter.js.git
cd bit-o-matter.js
npm install
```

Link the `bit` command:

```bash
ln -s $(pwd)/bit-o-matter.js ~/bin/bit
chmod +x bit-o-matter.js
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
```

Pairing uses BLE to commission the device onto your Wi-Fi network. The browser-based flow opens a local page with a camera QR scanner.

### Control devices

```
bit on <name>
bit off <name>
```

Matter devices and Tuya gangs are addressed the same way, by registry name.

### Tuya switches

A Tuya Wi-Fi relay gang is a registry entry in `~/.matter-cli/devices.json`:

```json
"4-433-2-1": { "driver": "tuya", "deviceId": "<tuya device id>", "ip": "192.168.1.245", "version": "3.4", "dp": 1 }
```

An absent `driver` means `matter`, so existing entries keep working. `dp` is the datapoint for that gang; DPs 1-4 are the gangs on the supported switches, and v1 exposes only `on`.

Local keys live in `secret.env` in the repo root (mode `600`, gitignored, never committed). `TUYA_SECRETS` points at a different path, which lets a deployment keep the file outside the checkout:

```
TUYA_DEVICE_1_NAME=<account name>
TUYA_DEVICE_1_ID=<tuya device id, matches the registry deviceId>
TUYA_DEVICE_1_KEY=<16-byte local key>
TUYA_DEVICE_1_IP=<lan ip>
TUYA_DEVICE_1_VERSION=<3.4 or 3.5>
```

The registry `ip` and `version` win over the same fields in `secret.env` when both are present; the key always comes from `secret.env`. A gang whose device id has no secret block logs the thing id at startup and answers `503 unreachable`. Keys never appear in logs, errors, or the registry.

Reserve the switch addresses in your router. There is no subnet discovery in v1, so a changed lease means editing the registry; until it is updated the gang answers `503`.

Provisioning a new switch needs its local key, which lives in the Tuya account's cloud data. Run a QR-login key extractor once, outside this service (`tuya-local-key` or an equivalent account-login tool; the account-free alternatives replace the key rather than recover it), then append the device block to `secret.env` and one registry entry per gang. Re-pairing a switch is the only reason to rerun it.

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

All state is stored in `~/.matter-cli/`:

| File | Contents |
|------|----------|
| `node0/` | Matter fabric and node credentials. Losing this requires re-pairing all devices. |
| `devices.json` | Friendly name to device mapping: `{id, endpoint}` for Matter, `{driver, deviceId, ip, version, dp}` for Tuya. |
| `wifi.json` | Saved Wi-Fi credentials (mode `0600`). |

Tuya keys are the one thing kept out of this directory: `secret.env` sits in the repo root, or wherever `TUYA_SECRETS` points.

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
```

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
