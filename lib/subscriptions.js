/**
 * Keep a Matter subscription open to every registered peer and feed attribute
 * reports into the state cache.
 */

// Cluster ID → { attributeId → propertyName }
const ATTR_MAP = new Map([
  [6,  new Map([[0, "on"]])],                    // OnOff: onOff
  [8,  new Map([[0, "brightness"]])],             // LevelControl: currentLevel
  [768, new Map([                                 // ColorControl
    [0, "hue"], [1, "saturation"],
    [3, "colorX"], [4, "colorY"],
    [7, "colorTemperature"],
  ])],
]);

export const DEFAULT_RETRY = {
  initialDelay: 15_000,
  maxDelay: 60 * 60_000,
  attemptTimeout: 60_000,
  jitter: 0.25,
};

export function nextDelay(delay, { maxDelay }) {
  return Math.min(delay * 2, maxDelay);
}

function jittered(delay, { jitter }) {
  return delay * (1 + jitter * (Math.random() * 2 - 1));
}

function formatDelay(ms) {
  return ms >= 60_000 ? `${Math.round(ms / 60_000)}m` : `${Math.round(ms / 1000)}s`;
}

/**
 * Start one independent subscribe loop per registered peer. Resolves to a stop
 * function once the loops are started; it never waits on a peer.
 *
 * @param {object} controller - matter.js ServerNode with ControllerBehavior
 * @param {object} options
 * @param {object} options.devices - name → { id, endpoint } registry snapshot
 * @param {Map} [options.cache] - written directly when onUpdate is absent
 * @param {function} [options.onUpdate] - callback(thingId, prop, value)
 * @param {function} [options.nameOf] - peerId → current registry name; undefined
 *   drops the report, a throw falls back to the boot-time name
 * @param {object} [options.retry] - overrides for DEFAULT_RETRY
 */
export async function subscribeAll(controller, {
  devices, cache = new Map(), onUpdate, nameOf, retry: retryOverrides,
} = {}) {
  const { Subscribe, Read } = await import("@matter/main/protocol");
  const retry = { ...DEFAULT_RETRY, ...retryOverrides };

  let stopped = false;
  const attempts = new Set();
  const sleepers = new Set();

  function sleep(ms) {
    return new Promise((resolve) => {
      const sleeper = { resolve, timer: setTimeout(() => { sleepers.delete(sleeper); resolve(); }, ms) };
      sleepers.add(sleeper);
    });
  }

  const nameById = new Map();
  for (const [name, info] of Object.entries(devices ?? {})) {
    if (info.driver !== "tuya") nameById.set(info.id, { name, endpoint: info.endpoint });
  }

  for (const peer of controller.peers) {
    const mapping = nameById.get(peer.id);
    if (!mapping) continue;
    if (!onUpdate && !cache.has(mapping.name)) cache.set(mapping.name, {});
    keepSubscribed(peer, mapping.name, mapping.endpoint);
  }

  async function keepSubscribed(peer, bootName, endpoint) {
    function currentName() {
      if (!nameOf) return bootName;
      try {
        return nameOf(peer.id);
      } catch {
        return bootName;
      }
    }

    let delay = retry.initialDelay;
    while (!stopped) {
      const attempt = new AbortController();
      attempts.add(attempt);
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; attempt.abort(); }, retry.attemptTimeout);
      let lost;
      const closed = new Promise((resolve) => { lost = resolve; });

      const request = Subscribe({ keepSubscriptions: true }, Read.Attribute({ endpoint }));
      // The Subscribe builder drops callbacks, so they go on the request itself.
      request.updated = async (data) => {
        for await (const chunk of data) {
          const name = currentName();
          if (name === undefined) continue;
          for (const report of chunk) applyReport(cache, name, report, onUpdate);
        }
      };
      request.closed = () => lost();

      try {
        await peer.interaction.subscribe(request, { abort: attempt.signal });
        clearTimeout(timer);
        console.log(`Subscribed to '${currentName() ?? bootName}' (${peer.id})`);
        delay = retry.initialDelay;
        await closed;
        if (stopped) return;
        console.error(`Subscription to '${currentName() ?? bootName}' (${peer.id}) closed; resubscribing`);
        continue;
      } catch (err) {
        clearTimeout(timer);
        if (stopped) return;
        const reason = timedOut ? `no answer in ${formatDelay(retry.attemptTimeout)}` : err.message;
        console.error(`Failed to subscribe to '${currentName() ?? bootName}' (${peer.id}): ${reason}; retrying in ${formatDelay(delay)}`);
      } finally {
        attempts.delete(attempt);
      }

      await sleep(jittered(delay, retry));
      delay = nextDelay(delay, retry);
    }
  }

  return function stop() {
    stopped = true;
    for (const attempt of attempts) attempt.abort();
    for (const sleeper of sleepers) {
      clearTimeout(sleeper.timer);
      sleeper.resolve();
    }
    sleepers.clear();
  };
}

function applyReport(cache, name, report, onUpdate) {
  if (report.kind !== "attr-value") return;
  const clusterMap = ATTR_MAP.get(report.path.clusterId);
  if (!clusterMap) return;
  const propName = clusterMap.get(report.path.attributeId);
  if (!propName) return;

  if (onUpdate) {
    onUpdate(name, propName, report.value);
  } else {
    const props = cache.get(name) ?? {};
    props[propName] = report.value;
    cache.set(name, props);
  }
}
