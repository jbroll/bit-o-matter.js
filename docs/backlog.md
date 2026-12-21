# Backlog

## Additional device actions and writable properties

Today the service writes `on` and `brightness` for Matter and `on` for Tuya gangs. `POST /things/:id/actions/:action` accepts `toggle` only. ColorControl properties (`hue`, `saturation`, `colorX`, `colorY`, `colorTemperature`) are read-only: they arrive through `ATTR_MAP` in `lib/subscriptions.js` and have no writer in `lib/properties.js`.

A new writable property needs entries in both maps, per `SERVICE.md`, "Adding Property Support". Which properties and actions matter depends on the devices actually paired; endpoint 1 is hardcoded at pair time, so multi-endpoint devices need endpoint discovery before their extra endpoints can be addressed.
