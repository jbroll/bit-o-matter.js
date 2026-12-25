const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const esc = (s) => s.replace(/[&<>"]/g, (c) => ESCAPES[c]);

// "Name=http://host:port,Other=http://..." -> [{ name, url }]
export function parseLinks(value) {
  if (!value?.trim()) return [];
  return value.split(",").map((item) => {
    const eq = item.indexOf("=");
    const name = item.slice(0, Math.max(eq, 0)).trim();
    const url = URL.parse(item.slice(eq + 1).trim());
    if (!name || !["http:", "https:"].includes(url?.protocol)) {
      throw new Error(`SERVICE_LINKS: expected name=http://host:port, got '${item.trim()}'`);
    }
    return { name, url: url.href };
  });
}

export function uiPageHtml({ name = "Bit O Matter", links = [] } = {}) {
  const nav = links.length
    ? `<nav aria-label="Other services">${links.map((l) => `<a href="${esc(l.url)}">${esc(l.name)}</a>`).join("")}</nav>`
    : "";
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>${esc(name)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<script>
  // Runs before the page paints, so a dark page does not flash white.
  var darkQuery = matchMedia("(prefers-color-scheme: dark)");
  function savedTheme() {
    try { return localStorage.getItem("theme") || "system"; } catch (err) { return "system"; }
  }
  function applyTheme(theme) {
    var dark = theme === "dark" || (theme === "system" && darkQuery.matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }
  applyTheme(savedTheme());
</script>
<style>
  :root{color-scheme:light;--bg:#fff;--button:#fff;--panel:#f5f5f5;--border:#ccc;--edge:#999;--line:#eee;--muted:#555;--accent:#68a;--accent-bg:#e8f0ff;--error:#c33;--on:#1c7c1c;--on-text:#fff;--off:#eee}
  :root[data-theme="dark"]{color-scheme:dark;--bg:#16181b;--button:#25292e;--panel:#25292e;--border:#444a52;--edge:#6b737d;--line:#30353b;--muted:#b3b9c0;--accent:#7aa2c8;--accent-bg:#22364d;--error:#ff8a80;--on:#2a8135;--on-text:#fff;--off:#30353b}
  *{box-sizing:border-box}
  body{font-family:system-ui,sans-serif;margin:0 auto;padding:1em;max-width:640px;background:var(--bg)}
  header{display:flex;align-items:center;justify-content:space-between;gap:.5em;margin-bottom:1em}
  h1{font-size:1.3em;margin:0;min-width:0;overflow-wrap:anywhere}
  nav{display:flex;flex-wrap:wrap;gap:.2em 1em;margin-left:auto}
  nav a{display:inline-flex;align-items:center;min-height:44px}
  h3{font-size:1.05em;margin:.2em 0}
  button{min-height:44px;min-width:44px;padding:.5em 1em;font-size:1em;border-radius:4px;border:1px solid var(--edge);background:var(--button);cursor:pointer}
  button:disabled{opacity:.5;cursor:default}
  button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
  #show-hidden,#show-settings{padding:.3em .6em;font-size:1.2em}
  .header-buttons{display:flex;gap:.5em}
  #show-hidden[aria-pressed="true"]{background:var(--accent-bg);border-color:var(--accent)}
  #heartbeat{font-size:.85em;white-space:nowrap}
  #heartbeat.fresh{color:var(--on)}
  #heartbeat.stale{color:var(--error)}
  #load-error{color:var(--error)}
  #things{display:flex;flex-direction:column;gap:.6em}
  .row{display:flex;align-items:center;justify-content:space-between;gap:.6em;border:1px solid var(--border);border-radius:6px;padding:.6em;cursor:pointer}
  .row .name{font-weight:600;flex:1;min-width:0;overflow-wrap:anywhere;text-align:left;border:none;background:none;padding:0}
  .row .handle{border:none;background:none;padding:0;color:var(--muted);font-size:1.3em;cursor:grab;touch-action:none}
  .row.dragging{background:var(--accent-bg);border-color:var(--accent)}
  .row.dragging .handle{cursor:grabbing}
  .state{color:var(--muted)}
  button.power{min-width:5.5em;font-weight:600;text-transform:uppercase;letter-spacing:.03em}
  button.power.on{background:var(--on);border-color:var(--on);color:var(--on-text)}
  button.power.off{background:var(--off);border-color:var(--edge);color:var(--muted)}
  button.power.unknown{background:var(--bg);border-style:dashed;color:var(--muted)}
  dialog{max-width:520px;width:calc(100% - 2em);border:1px solid var(--border);border-radius:8px;padding:1em;background:var(--bg)}
  dialog::backdrop{background:rgba(0,0,0,.4)}
  .dialog-head{display:flex;align-items:center;justify-content:space-between;gap:.5em}
  .dialog-head h2{font-size:1.2em;margin:0;min-width:0;overflow-wrap:anywhere}
  .field{margin:.7em 0}
  #thing-props{background:var(--panel);border-radius:4px;padding:.6em;margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
  #schedule-list,#settings-results{list-style:none;padding:0;margin:0}
  #schedule-list li{display:flex;align-items:center;justify-content:space-between;gap:.5em;padding:.3em 0;border-bottom:1px solid var(--line)}
  #schedule-list li span{flex:1;min-width:0;overflow-wrap:anywhere}
  #schedule-form{display:flex;flex-wrap:wrap;gap:.5em;align-items:center;margin-top:.6em}
  #schedule-list li.editing{background:var(--accent-bg)}
  #settings-results button{width:100%;margin-top:.4em;text-align:left}
  #location-form{display:flex;flex-wrap:wrap;gap:.5em;align-items:end}
  #location-form label{flex:1;min-width:8em}
  #location-form input{width:100%}
  #rename-form,#search-form{display:flex;gap:.5em}
  #rename-input,#search-input{flex:1;min-width:0}
  select,input[type="time"],input[type="text"],input[type="number"]{min-height:44px;font-size:1em;padding:.4em;border:1px solid var(--border);border-radius:4px;max-width:100%}
  label.check{display:flex;align-items:center;gap:.5em;min-height:44px;cursor:pointer}
  input[type="checkbox"]{width:22px;height:22px}
  .hidden{display:none}
  @media (max-width: 600px){
    body{padding:.6em}
    .row{flex-wrap:wrap}
    .row button.power{width:100%}
    #schedule-form{flex-direction:column;align-items:stretch}
    #schedule-form select,#schedule-form input,#schedule-form button{width:100%}
  }
</style>
</head>
<body>
  <header>
    <h1>${esc(name)}</h1>
    <span id="heartbeat" class="stale" role="status">waiting</span>
    ${nav}
    <div class="header-buttons">
      <button id="show-hidden" type="button" aria-pressed="false" title="Hidden devices are hidden" aria-label="Hidden devices are hidden">👁</button>
      <button id="show-settings" type="button" title="Settings" aria-label="Settings">⚙</button>
    </div>
  </header>

  <p id="load-error" class="hidden"></p>
  <div id="things"></div>

  <dialog id="thing-dialog">
    <div class="dialog-head">
      <h2 id="dialog-name"></h2>
      <button id="dialog-close" type="button" aria-label="Close">✕</button>
    </div>
    <p id="dialog-type" class="state"></p>
    <form id="rename-form" class="field">
      <input id="rename-input" type="text" aria-label="Device name" required>
      <button id="rename-save" type="submit">Rename</button>
    </form>
    <div class="field">
      <button id="dialog-toggle" type="button" class="power unknown">unknown</button>
    </div>
    <div class="field">
      <pre id="thing-props"></pre>
    </div>
    <div class="field">
      <label class="check"><input id="dialog-hidden" type="checkbox"> Hide this device</label>
    </div>
    <div class="field">
      <h3>Schedule</h3>
      <ul id="schedule-list"></ul>
      <form id="schedule-form">
        <select id="schedule-repeat" aria-label="Repeat">
          <option value="daily">Daily</option>
          <option value="weekly">Weekly</option>
        </select>
        <select id="schedule-day" aria-label="Weekday" class="hidden" disabled>
          <option value="mon">Mon</option>
          <option value="tue">Tue</option>
          <option value="wed">Wed</option>
          <option value="thu">Thu</option>
          <option value="fri">Fri</option>
          <option value="sat">Sat</option>
          <option value="sun">Sun</option>
        </select>
        <select id="schedule-when" aria-label="Time of day">
          <option value="time">At time</option>
          <option value="sunrise">Sunrise</option>
          <option value="sunset">Sunset</option>
        </select>
        <input id="schedule-time" type="time" aria-label="Time" required>
        <input id="schedule-offset" type="number" min="-180" max="180" step="1" placeholder="offset min" title="Minutes after, or before if negative" aria-label="Offset minutes, negative for before" class="hidden" disabled>
        <input id="schedule-jitter" type="number" min="0" max="120" step="1" placeholder="± min" aria-label="Random ± minutes">
        <select id="schedule-action" aria-label="Action">
          <option value="on">on</option>
          <option value="off">off</option>
        </select>
        <button id="schedule-add" type="submit">Add</button>
        <button id="schedule-cancel" type="button" class="hidden">Cancel</button>
      </form>
      <p id="schedule-note" class="state hidden">Set a location in Settings to use sunrise and sunset.</p>
    </div>
    <p id="dialog-error" class="state"></p>
  </dialog>

  <dialog id="settings-dialog" aria-labelledby="settings-title">
    <div class="dialog-head">
      <h2 id="settings-title">Settings</h2>
      <button id="settings-close" type="button" aria-label="Close">✕</button>
    </div>
    <h3><label for="theme-select">Theme</label></h3>
    <select id="theme-select">
      <option value="system">System</option>
      <option value="light">Light</option>
      <option value="dark">Dark</option>
    </select>
    <h3>Location</h3>
    <p id="settings-location"></p>
    <form id="search-form" class="field">
      <input id="search-input" type="text" placeholder="Zip code or town" aria-label="Zip code or town" required>
      <button id="search-button" type="submit">Search</button>
    </form>
    <ul id="settings-results"></ul>
    <form id="location-form" class="field">
      <label>Latitude <input id="location-lat" type="number" min="-90" max="90" step="any" required></label>
      <label>Longitude <input id="location-lon" type="number" min="-180" max="180" step="any" required></label>
      <button type="submit">Save</button>
      <button id="location-clear" type="button">Clear</button>
    </form>
    <p id="settings-status" class="state" role="status"></p>
    <p class="state">Search data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors</p>
  </dialog>

  <script>
    var DAY_LABELS = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };
    var showHidden = false;
    var things = [];
    var rowsById = {};
    var dragging = null;
    var orderSaved = Promise.resolve();
    var current = null;
    var editing = null;
    var site = { location: null, sun: {} };
    var lastHeartbeat = 0;
    var heartbeatEl = document.getElementById("heartbeat");

    function renderHeartbeat() {
      if (!heartbeatEl) return;
      var fresh = lastHeartbeat && (Date.now() - lastHeartbeat <= 5 * 60 * 1000);
      heartbeatEl.className = fresh ? "fresh" : "stale";
      heartbeatEl.textContent = lastHeartbeat
        ? (fresh ? "live " : "stale ") + new Date(Math.round(lastHeartbeat / 60000) * 60000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
        : "waiting";
      heartbeatEl.title = fresh ? "Connected to the service" : "No heartbeat for over five minutes";
    }

    var dialog = document.getElementById("thing-dialog");
    var dialogName = document.getElementById("dialog-name");
    var dialogType = document.getElementById("dialog-type");
    var dialogToggle = document.getElementById("dialog-toggle");
    var dialogHidden = document.getElementById("dialog-hidden");
    var renameInput = document.getElementById("rename-input");
    var dialogError = document.getElementById("dialog-error");
    var thingProps = document.getElementById("thing-props");
    var scheduleList = document.getElementById("schedule-list");
    var repeatSel = document.getElementById("schedule-repeat");
    var daySel = document.getElementById("schedule-day");
    var actionSel = document.getElementById("schedule-action");
    var timeInput = document.getElementById("schedule-time");
    var whenSel = document.getElementById("schedule-when");
    var offsetInput = document.getElementById("schedule-offset");
    var scheduleNote = document.getElementById("schedule-note");
    var settingsDialog = document.getElementById("settings-dialog");
    var settingsLocation = document.getElementById("settings-location");
    var settingsResults = document.getElementById("settings-results");
    var settingsStatus = document.getElementById("settings-status");
    var searchInput = document.getElementById("search-input");
    var searchButton = document.getElementById("search-button");
    var latInput = document.getElementById("location-lat");
    var lonInput = document.getElementById("location-lon");
    var clearButton = document.getElementById("location-clear");
    var jitterInput = document.getElementById("schedule-jitter");
    var scheduleSubmit = document.getElementById("schedule-add");
    var scheduleCancel = document.getElementById("schedule-cancel");
    var loadError = document.getElementById("load-error");
    var thingsEl = document.getElementById("things");
    var eyeBtn = document.getElementById("show-hidden");

    function errorMessage(r) {
      return r.json().catch(function () { return {}; }).then(function (b) {
        throw new Error((b && b.message) || ("HTTP " + r.status));
      });
    }

    function stateOf(props) {
      if (props && props.on === true) return "on";
      if (props && props.on === false) return "off";
      return "unknown";
    }

    function isOn(props) {
      return !!(props && props.on === true);
    }

    function updateToggleButton(btn, props) {
      var s = stateOf(props);
      var label = isOn(props) ? "On, press to turn off" : "Off, press to turn on";
      if (s === "unknown") label = "State unknown, press to turn on";
      btn.className = "power " + s;
      btn.textContent = s;
      btn.setAttribute("aria-pressed", isOn(props) ? "true" : "false");
      btn.title = label;
      btn.setAttribute("aria-label", label);
    }

    function showError(msg) {
      loadError.textContent = msg;
      loadError.classList.remove("hidden");
    }

    function setDialogError(msg) {
      dialogError.textContent = msg;
    }

    function findThing(id) {
      for (var i = 0; i < things.length; i++) {
        if (things[i].id === id) return things[i];
      }
      return null;
    }

    function updateEye() {
      eyeBtn.setAttribute("aria-pressed", showHidden ? "true" : "false");
      var label = showHidden ? "Hidden devices are shown" : "Hidden devices are hidden";
      eyeBtn.title = label;
      eyeBtn.setAttribute("aria-label", label);
    }

    function isShown(t) {
      return showHidden || t.hidden !== true;
    }

    // Moves the neighbour, not the row: re-inserting the row would drop its
    // focus and pointer capture.
    function stepRow(row, down) {
      var other = down ? row.nextElementSibling : row.previousElementSibling;
      if (!other) return false;
      thingsEl.insertBefore(other, down ? row : row.nextElementSibling);
      return true;
    }

    function dragTo(row, y) {
      function middle(el) {
        var box = el.getBoundingClientRect();
        return box.top + box.height / 2;
      }
      while (row.nextElementSibling && y > middle(row.nextElementSibling)) stepRow(row, true);
      while (row.previousElementSibling && y < middle(row.previousElementSibling)) stepRow(row, false);
    }

    // Hidden devices that are not shown keep their places in the full list.
    function saveOrder() {
      var ids = Array.from(thingsEl.children, function (row) { return row.getAttribute("data-id"); });
      var before = things;
      var shown = things.filter(isShown).sort(function (a, b) { return ids.indexOf(a.id) - ids.indexOf(b.id); });
      things = things.map(function (t) { return isShown(t) ? shown.shift() : t; });
      if (things.every(function (t, i) { return t === before[i]; })) return;
      var order = things.map(function (t) { return t.id; });
      orderSaved = orderSaved.then(function () {
        return fetch("/things", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ order: order })
        });
      }).then(function (r) {
        if (!r.ok) return errorMessage(r);
      }).catch(function (err) {
        return loadThings().then(function () { showError("Could not save the order: " + err.message); });
      });
    }

    function makeHandle(row, id) {
      var handle = document.createElement("button");
      handle.type = "button";
      handle.className = "handle";
      handle.textContent = "☰";
      handle.title = "Drag to reorder, or use the up and down arrow keys";
      handle.setAttribute("aria-label", "Reorder " + id);
      handle.addEventListener("pointerdown", function (e) {
        if (e.button !== 0 || dragging) return;
        dragging = row;
        row.classList.add("dragging");
        handle.setPointerCapture(e.pointerId);
      });
      handle.addEventListener("pointermove", function (e) {
        if (dragging === row) dragTo(row, e.clientY);
      });
      function finish(save) {
        if (dragging !== row) return;
        dragging = null;
        if (save) saveOrder();
        renderList();
      }
      handle.addEventListener("pointerup", function () { finish(true); });
      handle.addEventListener("pointercancel", function () { finish(false); });
      handle.addEventListener("keydown", function (e) {
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        e.preventDefault();
        if (!dragging && stepRow(row, e.key === "ArrowDown")) saveOrder();
      });
      return handle;
    }

    function renderRow(t) {
      var row = document.createElement("div");
      row.className = "row";
      row.setAttribute("data-id", t.id);

      var name = document.createElement("button");
      name.type = "button";
      name.className = "name";
      name.textContent = t.id;
      name.addEventListener("click", function () { openDialog(t.id); });

      var btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("data-thing", t.id);
      updateToggleButton(btn, t.properties);
      btn.addEventListener("click", function (e) {
        e.stopPropagation();
        sendOn(t.id, !isOn(t.properties)).catch(function (err) {
          showError("Could not change state: " + err.message);
        });
      });

      row.appendChild(makeHandle(row, t.id));
      row.appendChild(name);
      row.appendChild(btn);
      row.addEventListener("click", function (e) {
        if (e.target.closest("button")) return;
        openDialog(t.id);
      });

      rowsById[t.id] = { btn: btn };
      return row;
    }

    function renderList() {
      if (dragging) return; // finish() renders
      thingsEl.textContent = "";
      rowsById = {};
      var shown = things.filter(isShown);
      shown.forEach(function (t) { thingsEl.appendChild(renderRow(t)); });
    }

    function updateRow(t) {
      var refs = rowsById[t.id];
      if (!refs) return;
      updateToggleButton(refs.btn, t.properties);
    }

    function loadThings() {
      return fetch("/things").then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      }).then(function (list) {
        things = Array.isArray(list) ? list : [];
        loadError.classList.add("hidden");
        loadError.textContent = "";
        renderList();
      }).catch(function (err) {
        dragging = null;
        thingsEl.textContent = "";
        rowsById = {};
        showError("Could not load devices: " + err.message);
      });
    }

    function sendOn(id, value) {
      return fetch("/things/" + encodeURIComponent(id) + "/properties/on", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: value })
      }).then(function (r) {
        if (!r.ok) return errorMessage(r);
      });
    }

    function putName(id, name) {
      return fetch("/things/" + encodeURIComponent(id) + "/name", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: name })
      }).then(function (r) {
        if (!r.ok) return errorMessage(r);
      });
    }

    function putSettings(id, body) {
      return fetch("/things/" + encodeURIComponent(id) + "/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      }).then(function (r) {
        if (!r.ok) return errorMessage(r);
        return r.json().catch(function () { return null; });
      });
    }

    function formatValue(v) {
      return typeof v === "object" && v !== null ? JSON.stringify(v) : String(v);
    }

    function renderDialogProps() {
      var props = (current && current.properties) || {};
      var keys = Object.keys(props);
      thingProps.textContent = keys.length
        ? keys.map(function (k) { return k + ": " + formatValue(props[k]); }).join("\\n")
        : "No cached state";
      updateToggleButton(dialogToggle, props);
    }

    function formatTime(time) {
      return new Date("2000-01-01T" + time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    }

    function timeLabel(entry) {
      if (entry.time !== "sunrise" && entry.time !== "sunset") return formatTime(entry.time);
      var offset = entry.offsetMinutes || 0;
      var label = entry.time + (offset ? (offset < 0 ? " −" : " +") + Math.abs(offset) + "m" : "");
      if (!site.location) return label + " (no location)";
      if (!site.sun[entry.time]) return label;
      var parts = site.sun[entry.time].split(":");
      var minutes = (Number(parts[0]) * 60 + Number(parts[1]) + offset + 1440) % 1440;
      var clock = [Math.floor(minutes / 60), minutes % 60].map(function (n) { return String(n).padStart(2, "0"); });
      return label + " (" + formatTime(clock.join(":")) + ")";
    }

    function entryLabel(entry) {
      var time = timeLabel(entry);
      var when = entry.repeat === "weekly"
        ? (DAY_LABELS[entry.day] || entry.day) + " " + time
        : "Daily " + time;
      return when + (entry.jitterMinutes ? " ±" + entry.jitterMinutes + "m" : "") + " — " + entry.action;
    }

    function renderSchedule() {
      scheduleList.textContent = "";
      if (current.schedule.length === 0) {
        var empty = document.createElement("li");
        empty.className = "state";
        empty.textContent = "No schedule entries";
        scheduleList.appendChild(empty);
        return;
      }
      current.schedule.forEach(function (entry, i) {
        var li = document.createElement("li");
        li.classList.toggle("editing", i === editing);
        var text = document.createElement("span");
        text.textContent = entryLabel(entry);
        var edit = document.createElement("button");
        edit.type = "button";
        edit.textContent = "Edit";
        edit.addEventListener("click", function () { startEdit(i); });
        var remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "Remove";
        remove.addEventListener("click", function () { removeEntry(i); });
        li.appendChild(text);
        li.appendChild(edit);
        li.appendChild(remove);
        scheduleList.appendChild(li);
      });
    }

    function renderDialog() {
      dialogName.textContent = current.id;
      renameInput.value = current.id;
      dialogType.textContent = current.type || "unknown";
      renderDialogProps();
      dialogHidden.checked = current.hidden;
      if (editing !== null) resetScheduleForm();
      renderSchedule();
      setDialogError("");
    }

    function takeThing(data, fallbackId) {
      return {
        id: data.id || fallbackId,
        type: data.type || "",
        properties: data.properties || {},
        hidden: data.hidden === true,
        schedule: Array.isArray(data.schedule) ? data.schedule : []
      };
    }

    function fetchThing(id) {
      return fetch("/things/" + encodeURIComponent(id)).then(function (r) {
        if (!r.ok) return errorMessage(r);
        return r.json();
      });
    }

    function refreshDialog() {
      var id = current.id;
      return fetchThing(id).then(function (data) {
        if (!current || current.id !== id) return;
        current = takeThing(data, id);
        renderDialog();
      }).catch(function (err) {
        setDialogError("Could not refresh device: " + err.message);
      });
    }

    function loadSettings() {
      return fetch("/settings").then(function (r) {
        if (!r.ok) return errorMessage(r);
        return r.json();
      }).then(function (data) {
        site = data;
        for (var i = 1; i < whenSel.options.length; i++) whenSel.options[i].disabled = !site.location;
        scheduleNote.classList.toggle("hidden", !!site.location);
      });
    }

    function openDialog(id) {
      Promise.all([fetchThing(id), loadSettings()]).then(function (loaded) {
        current = takeThing(loaded[0], id);
        renderDialog();
        if (!dialog.open) dialog.showModal();
      }).catch(function (err) {
        showError("Could not load device: " + err.message);
      });
    }

    function resetScheduleForm() {
      editing = null;
      timeInput.value = "";
      offsetInput.value = "";
      jitterInput.value = "";
      scheduleSubmit.textContent = "Add";
      scheduleCancel.classList.add("hidden");
    }

    function startEdit(index) {
      var entry = current.schedule[index];
      editing = index;
      repeatSel.value = entry.repeat;
      if (entry.day) daySel.value = entry.day;
      syncDay();
      var sun = entry.time === "sunrise" || entry.time === "sunset";
      whenSel.value = sun ? entry.time : "time";
      syncWhen();
      timeInput.value = sun ? "" : entry.time;
      offsetInput.value = entry.offsetMinutes || "";
      jitterInput.value = entry.jitterMinutes || "";
      actionSel.value = entry.action;
      scheduleSubmit.textContent = "Save";
      scheduleCancel.classList.remove("hidden");
      setDialogError("");
      renderSchedule();
      (sun ? offsetInput : timeInput).focus();
    }

    function removeEntry(index) {
      if (!current) return;
      var next = current.schedule.filter(function (_, i) { return i !== index; });
      putSettings(current.id, { schedule: next, hidden: current.hidden }).then(function () {
        return refreshDialog();
      }).catch(function (err) {
        setDialogError("Could not remove entry: " + err.message);
      });
    }

    function syncDay() {
      var weekly = repeatSel.value === "weekly";
      daySel.classList.toggle("hidden", !weekly);
      daySel.disabled = !weekly;
    }

    var themeSel = document.getElementById("theme-select");
    themeSel.value = savedTheme();
    themeSel.addEventListener("change", function () {
      try { localStorage.setItem("theme", themeSel.value); } catch (err) { /* applies until reload */ }
      applyTheme(themeSel.value);
    });
    darkQuery.addEventListener("change", function () { applyTheme(themeSel.value); });

    function syncWhen() {
      var sun = whenSel.value !== "time";
      timeInput.classList.toggle("hidden", sun);
      timeInput.disabled = sun;
      offsetInput.classList.toggle("hidden", !sun);
      offsetInput.disabled = !sun;
    }

    function renderSettings() {
      var loc = site.location;
      var sun = site.sun;
      settingsLocation.textContent = !loc ? "No location set"
        : (loc.label ? loc.label + ". " : "")
          + (sun.sunrise && sun.sunset
            ? "Today: sunrise " + formatTime(sun.sunrise) + ", sunset " + formatTime(sun.sunset)
            : "The sun does not rise or set there today");
      latInput.value = loc ? loc.lat : "";
      lonInput.value = loc ? loc.lon : "";
      clearButton.disabled = !loc;
    }

    function putLocation(location) {
      settingsStatus.textContent = "";
      return fetch("/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ location: location })
      }).then(function (r) {
        if (!r.ok) return errorMessage(r);
        return loadSettings();
      }).then(function () {
        settingsResults.textContent = "";
        searchInput.value = "";
        renderSettings();
        settingsStatus.textContent = location ? "Location saved" : "Location cleared";
      }).catch(function (err) {
        settingsStatus.textContent = "Could not save location: " + err.message;
      });
    }

    function searchPlaces(text) {
      var query = /^\\d{5}$/.test(text)
        ? "postalcode=" + text + "&countrycodes=us"
        : "q=" + encodeURIComponent(text);
      return fetch("https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&" + query).then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      });
    }

    function renderResults(places) {
      places.forEach(function (place) {
        var li = document.createElement("li");
        var pick = document.createElement("button");
        pick.type = "button";
        pick.textContent = place.display_name;
        pick.addEventListener("click", function () {
          putLocation({ lat: Number(place.lat), lon: Number(place.lon), label: place.display_name });
        });
        li.appendChild(pick);
        settingsResults.appendChild(li);
      });
      settingsStatus.textContent = places.length ? "" : "Nothing found";
    }

    document.getElementById("show-settings").addEventListener("click", function () {
      loadSettings().then(function () {
        settingsResults.textContent = "";
        settingsStatus.textContent = "";
        renderSettings();
        settingsDialog.showModal();
      }).catch(function (err) {
        showError("Could not load settings: " + err.message);
      });
    });

    document.getElementById("settings-close").addEventListener("click", function () {
      settingsDialog.close();
    });

    document.getElementById("search-form").addEventListener("submit", function (e) {
      e.preventDefault();
      var text = searchInput.value.trim();
      if (!text || searchButton.disabled) return;
      searchButton.disabled = true;
      settingsResults.textContent = "";
      settingsStatus.textContent = "Searching…";
      searchPlaces(text).then(renderResults).catch(function (err) {
        settingsStatus.textContent = "Search failed: " + err.message;
      }).then(function () {
        // Nominatim allows one request a second.
        setTimeout(function () { searchButton.disabled = false; }, 1000);
      });
    });

    document.getElementById("location-form").addEventListener("submit", function (e) {
      e.preventDefault();
      var lat = Number(latInput.value);
      var lon = Number(lonInput.value);
      var old = site.location;
      var same = old && old.lat === lat && old.lon === lon;
      putLocation({ lat: lat, lon: lon, label: same ? old.label : "" });
    });

    clearButton.addEventListener("click", function () { putLocation(null); });

    eyeBtn.addEventListener("click", function () {
      showHidden = !showHidden;
      updateEye();
      renderList();
    });

    dialogToggle.addEventListener("click", function () {
      if (!current) return;
      sendOn(current.id, !isOn(current.properties)).catch(function (err) {
        setDialogError("Could not change state: " + err.message);
      });
    });

    dialogHidden.addEventListener("change", function () {
      if (!current) return;
      var checked = dialogHidden.checked;
      var id = current.id;
      putSettings(id, { hidden: checked, schedule: current.schedule }).then(function (state) {
        if (!current || current.id !== id) return;
        current.hidden = state && typeof state === "object" && "hidden" in state
          ? state.hidden === true
          : checked;
        if (current.hidden && !showHidden) {
          dialog.close();
          current = null;
          loadThings();
        } else {
          loadThings();
        }
      }).catch(function (err) {
        dialogHidden.checked = !checked;
        setDialogError("Could not update device: " + err.message);
      });
    });

    document.getElementById("dialog-close").addEventListener("click", function () {
      dialog.close();
    });

    dialog.addEventListener("close", function () {
      current = null;
    });

    document.getElementById("rename-form").addEventListener("submit", function (e) {
      e.preventDefault();
      if (!current) return;
      var id = current.id;
      var name = renameInput.value.trim();
      if (!name || name === id) return;
      putName(id, name).then(function () {
        if (current && current.id === id) current.id = name;
        loadThings();
        if (current) return refreshDialog();
      }).catch(function (err) {
        setDialogError("Could not rename device: " + err.message);
      });
    });

    whenSel.addEventListener("change", syncWhen);
    repeatSel.addEventListener("change", syncDay);
    syncDay();

    scheduleCancel.addEventListener("click", function () {
      resetScheduleForm();
      setDialogError("");
      renderSchedule();
    });

    document.getElementById("schedule-form").addEventListener("submit", function (e) {
      e.preventDefault();
      if (!current) return;
      var sun = whenSel.value !== "time";
      var time = sun ? whenSel.value : timeInput.value;
      if (!time) {
        setDialogError("Choose a time");
        return;
      }
      var jitterRaw = jitterInput.value;
      var jitterMinutes = 0;
      if (jitterRaw !== "") {
        jitterMinutes = Number(jitterRaw);
        if (!Number.isInteger(jitterMinutes) || jitterMinutes < 0 || jitterMinutes > 120) {
          setDialogError("Random minutes must be 0-120");
          return;
        }
      }
      var repeat = repeatSel.value;
      var entry = { repeat: repeat, time: time, action: actionSel.value };
      if (repeat === "weekly") entry.day = daySel.value;
      if (sun && Number(offsetInput.value)) entry.offsetMinutes = Number(offsetInput.value);
      if (jitterMinutes > 0) entry.jitterMinutes = jitterMinutes;
      var next = current.schedule.slice();
      next[editing === null ? next.length : editing] = entry;
      putSettings(current.id, { schedule: next, hidden: current.hidden }).then(function () {
        resetScheduleForm();
        return refreshDialog();
      }).catch(function (err) {
        setDialogError("Could not save entry: " + err.message);
      });
    });

    var es = new EventSource("/events");
    es.addEventListener("message", function (e) {
      var msg;
      try { msg = JSON.parse(e.data); } catch (err) { return; }
      if (msg && typeof msg.heartbeat === "number") {
        lastHeartbeat = Date.now();
        renderHeartbeat();
        return;
      }
      if (!msg || !msg.thing) return;
      if (msg.renamed) {
        if (current && current.id === msg.thing) {
          current.id = msg.renamed;
          refreshDialog();
        }
        loadThings();
        return;
      }
      var t = findThing(msg.thing);
      if (t) {
        if (!t.properties) t.properties = {};
        t.properties[msg.property] = msg.value;
        updateRow(t);
      }
      if (current && current.id === msg.thing) {
        if (!current.properties) current.properties = {};
        current.properties[msg.property] = msg.value;
        renderDialogProps();
      }
    });
    es.addEventListener("open", function () {
      loadThings();
    });
    setInterval(renderHeartbeat, 30000);

    updateEye();
    renderHeartbeat();
    loadThings();
  </script>
</body>
</html>`;
}
