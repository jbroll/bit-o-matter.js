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
<style>
  *{box-sizing:border-box}
  body{font-family:system-ui,sans-serif;margin:0 auto;padding:1em;max-width:640px}
  header{display:flex;align-items:center;justify-content:space-between;gap:.5em;margin-bottom:1em}
  h1{font-size:1.3em;margin:0;min-width:0;overflow-wrap:anywhere}
  nav{display:flex;flex-wrap:wrap;gap:.2em 1em;margin-left:auto}
  nav a{display:inline-flex;align-items:center;min-height:44px}
  h3{font-size:1.05em;margin:.2em 0}
  button{min-height:44px;min-width:44px;padding:.5em 1em;font-size:1em;border-radius:4px;border:1px solid #999;background:#fff;cursor:pointer}
  button:disabled{opacity:.5;cursor:default}
  button:focus-visible{outline:2px solid #68a;outline-offset:2px}
  #show-hidden{padding:.3em .6em;font-size:1.2em}
  #show-hidden[aria-pressed="true"]{background:#e8f0ff;border-color:#68a}
  #load-error{color:#c33}
  #things{display:flex;flex-direction:column;gap:.6em}
  .row{display:flex;align-items:center;justify-content:space-between;gap:.6em;border:1px solid #ccc;border-radius:6px;padding:.6em;cursor:pointer}
  .row .name{font-weight:600;flex:1;min-width:0;overflow-wrap:anywhere;text-align:left;border:none;background:none;padding:0}
  .state{color:#555}
  button.power{min-width:5.5em;font-weight:600;text-transform:uppercase;letter-spacing:.03em}
  button.power.on{background:#2a2;border-color:#1f8a1f;color:#fff}
  button.power.off{background:#eee;border-color:#aaa;color:#555}
  button.power.unknown{background:#fff;border-style:dashed;color:#888}
  dialog{max-width:520px;width:calc(100% - 2em);border:1px solid #ccc;border-radius:8px;padding:1em}
  dialog::backdrop{background:rgba(0,0,0,.4)}
  .dialog-head{display:flex;align-items:center;justify-content:space-between;gap:.5em}
  .dialog-head h2{font-size:1.2em;margin:0;min-width:0;overflow-wrap:anywhere}
  .field{margin:.7em 0}
  #thing-props{background:#f5f5f5;border-radius:4px;padding:.6em;margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
  #schedule-list{list-style:none;padding:0;margin:0}
  #schedule-list li{display:flex;align-items:center;justify-content:space-between;gap:.5em;padding:.3em 0;border-bottom:1px solid #eee}
  #schedule-list li span{flex:1;min-width:0;overflow-wrap:anywhere}
  #schedule-form{display:flex;flex-wrap:wrap;gap:.5em;align-items:center;margin-top:.6em}
  #schedule-list li.editing{background:#e8f0ff}
  #rename-form{display:flex;gap:.5em}
  #rename-input{flex:1;min-width:0}
  select,input[type="time"],input[type="text"],#schedule-jitter{min-height:44px;font-size:1em;padding:.4em;border:1px solid #ccc;border-radius:4px;max-width:100%}
  label.check{display:flex;align-items:center;gap:.5em;min-height:44px;cursor:pointer}
  input[type="checkbox"]{width:22px;height:22px}
  .hidden{display:none}
  @media (max-width: 600px){
    body{padding:.6em}
    .row{flex-direction:column;align-items:stretch}
    .row button{width:100%}
    #schedule-form{flex-direction:column;align-items:stretch}
    #schedule-form select,#schedule-form input,#schedule-form button{width:100%}
  }
</style>
</head>
<body>
  <header>
    <h1>${esc(name)}</h1>
    ${nav}
    <button id="show-hidden" type="button" aria-pressed="false" title="Hidden devices are hidden" aria-label="Hidden devices are hidden">👁</button>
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
        <input id="schedule-time" type="time" aria-label="Time" required>
        <input id="schedule-jitter" type="number" min="0" max="120" step="1" placeholder="± min" aria-label="Random ± minutes">
        <select id="schedule-action" aria-label="Action">
          <option value="on">on</option>
          <option value="off">off</option>
        </select>
        <button id="schedule-add" type="submit">Add</button>
        <button id="schedule-cancel" type="button" class="hidden">Cancel</button>
      </form>
    </div>
    <p id="dialog-error" class="state"></p>
  </dialog>

  <script>
    var DAY_LABELS = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };
    var showHidden = false;
    var things = [];
    var rowsById = {};
    var current = null;
    var editing = null;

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

    function renderRow(t) {
      var row = document.createElement("div");
      row.className = "row";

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
      thingsEl.textContent = "";
      rowsById = {};
      var shown = things.filter(function (t) { return showHidden || t.hidden !== true; });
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

    function entryLabel(entry) {
      var time = formatTime(entry.time);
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

    function openDialog(id) {
      fetchThing(id).then(function (data) {
        current = takeThing(data, id);
        renderDialog();
        if (!dialog.open) dialog.showModal();
      }).catch(function (err) {
        showError("Could not load device: " + err.message);
      });
    }

    function resetScheduleForm() {
      editing = null;
      timeInput.value = "";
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
      timeInput.value = entry.time;
      jitterInput.value = entry.jitterMinutes || "";
      actionSel.value = entry.action;
      scheduleSubmit.textContent = "Save";
      scheduleCancel.classList.remove("hidden");
      setDialogError("");
      renderSchedule();
      timeInput.focus();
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
      var time = timeInput.value;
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

    updateEye();
    loadThings();
  </script>
</body>
</html>`;
}
