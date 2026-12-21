# Backlog

## Restore the Bluetooth adapter after BLE commissioning

`bit pair` and `bit scan` import `@matter/nodejs-ble`, which drives `hci0`
through `@stoprocent/noble`'s raw HCI socket. The `node` binary carries
`cap_net_raw`/`cap_net_admin`, so noble resets the controller and rewrites scan
enable without going through BlueZ's mgmt interface. BlueZ never learns, and the
settings stay wrong after the process exits.

Observed on 2026-09-03 after registering a plug:

- `btmgmt info` lost `connectable` from `current settings`, and the device class
  went to `0x000000`. With page scan off, the BR/EDR keyboard could not page the
  host, so it could never reconnect. `sudo btmgmt connectable on` restored it.
- Both HID devices dropped their links. The keyboard was left with a half-open
  HIDP session: BlueZ reported `Connected: yes` and the uhid node still existed,
  but `bluetoothd` logged `hidp_report_req_timeout ... GET_REPORT request timed
  out` every 33s and no keystrokes arrived. `bluetoothctl disconnect` cleared it.
- The host was left with no local keyboard or mouse. Recovery required ssh.

### What to build

Wrap the BLE-using paths so the adapter is put back the way it was found:

1. Before importing `@matter/nodejs-ble`, read `btmgmt info` and record the
   `current settings` flags and the device class.
2. In a `finally`, restore anything that changed. At minimum `connectable`,
   which is the flag that strands classic HID devices.
3. Reconnect devices that were connected before the takeover, or at least print
   which ones dropped so the operator knows what to expect.

Both entry points need it: `getController({ ble: true })` in `lib/controller.js`
for `pair`, and `bleScan()` in `lib/commands.js` for `scan`.

`btmgmt` needs root. Passwordless `sudo` works on `listener`. If depending on
sudo is unacceptable, toggling `Powered` off and on over BlueZ's D-Bus interface
also reapplies the daemon's settings and needs no root, but it drops every
active link, so it is the worse option while HID devices are in use.

### Verifying a fix

Needs a real Matter device to commission. Before and after a `bit pair` run,
compare `sudo btmgmt info` and `bluetoothctl devices Connected`. A correct fix
leaves both unchanged once the command exits.

### Open, not caused by this bug

The M585 mouse was found advertising as `D1:73:35:D7:BE:37` while the host's
bond is against `D1:73:35:D7:BE:36`. That is a different Easy-Switch channel on
the mouse, not adapter damage. Pressing the channel button on the mouse fixes it.
