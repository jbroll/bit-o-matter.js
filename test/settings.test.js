import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { createService } from "../lib/service.js";
import { setBaseDir, ensureDirs, loadLocation } from "../lib/store.js";

let dir, svc, url;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "settings-test-"));
  setBaseDir(dir);
  ensureDirs();
  svc = createService({ port: 0 });
  url = `http://127.0.0.1:${(await svc.listen()).address().port}/settings`;
});

afterEach(async () => {
  await svc.close();
  fs.rmSync(dir, { recursive: true });
});

const get = async () => (await fetch(url)).json();
const put = (body) => fetch(url, { method: "PUT", body: JSON.stringify(body) });
const place = { lat: 40.7, lon: -74, label: "New York" };

describe("/settings", () => {
  it("has no location or sun times at first", async () => {
    assert.deepEqual(await get(), { location: null, sun: { sunrise: null, sunset: null } });
  });
  it("stores a location and reports today's sun times", async () => {
    assert.equal((await put({ location: place })).status, 204);
    const body = await get();
    assert.deepEqual(body.location, place);
    assert.match(body.sun.sunrise, /^\d\d:\d\d$/);
    assert.match(body.sun.sunset, /^\d\d:\d\d$/);
    assert.deepEqual(loadLocation(), place);
  });
  it("clears the location with null", async () => {
    await put({ location: place });
    assert.equal((await put({ location: null })).status, 204);
    assert.equal((await get()).location, null);
  });
  it("rejects invalid locations and keeps the stored one", async () => {
    await put({ location: place });
    const bad = [undefined, [], {}, { location: "x" }, { location: { lat: 91, lon: 0 } }, { location: { lat: 0, lon: 181 } },
      { location: { lat: "40", lon: 0 } }, { location: { lat: 0 } }, { location: { ...place, label: 5 } }];
    for (const body of bad) {
      const res = await put(body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal((await res.json()).error, "invalid_input");
    }
    assert.deepEqual((await get()).location, place);
  });
  it("reads an unreadable settings file as no location", async () => {
    fs.writeFileSync(path.join(dir, "settings.json"), "{broken");
    assert.equal((await get()).location, null);
  });
});
