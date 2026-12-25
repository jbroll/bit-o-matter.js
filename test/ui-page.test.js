import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { uiPageHtml, parseLinks } from "../lib/ui-page.js";

describe("uiPageHtml", () => {
  it("returns a complete HTML document", () => {
    const html = uiPageHtml();
    assert.match(html, /^<!DOCTYPE html>/);
    assert.match(html, /<\/html>\s*$/);
  });
  it("contains the eyeball toggle, device dialogue, and schedule form", () => {
    const html = uiPageHtml();
    assert.match(html, /id="show-hidden"/);
    assert.match(html, /<dialog/);
    assert.match(html, /type="time"/);
    assert.match(html, /weekly/);
    assert.match(html, /id="schedule-day"/);
    assert.match(html, /id="schedule-jitter"/);
    assert.match(html, /entry\.jitterMinutes \? " ±"/);
    assert.match(html, /\/events/);
  });
  it("labels schedule entries in the locale's time format", () => {
    const source = uiPageHtml().match(/var DAY_LABELS = .*;|function (formatTime|timeLabel|entryLabel)\([\s\S]*?\n    \}/g).join("\n");
    const label = (locale, entry, site = { location: null, sun: {} }) => {
      class LocaleDate extends Date {
        toLocaleTimeString(_, options) { return super.toLocaleTimeString(locale, options); }
      }
      return new Function("Date", "site", `${source}\nreturn entryLabel;`)(LocaleDate, site)(entry).replace(/\u202f/g, " ");
    };
    const evening = { repeat: "daily", time: "22:58", action: "on" };
    assert.equal(label("en-US", evening), "Daily 10:58 PM — on");
    assert.equal(label("en-GB", evening), "Daily 22:58 — on");
    assert.equal(
      label("en-US", { repeat: "weekly", day: "mon", time: "07:05", action: "off", jitterMinutes: 15 }),
      "Mon 7:05 AM ±15m — off",
    );
    const site = { location: {}, sun: { sunrise: "07:18", sunset: "16:32" } };
    const sunset = { ...evening, time: "sunset", offsetMinutes: -20, jitterMinutes: 10 };
    assert.equal(label("en-US", sunset, site), "Daily sunset −20m (4:12 PM) ±10m — on");
    assert.equal(label("en-US", { ...evening, time: "sunrise" }, site), "Daily sunrise (7:18 AM) — on");
    assert.equal(label("en-US", { ...evening, time: "sunrise", offsetMinutes: 5 }, site), "Daily sunrise +5m (7:23 AM) — on");
    assert.equal(label("en-US", sunset), "Daily sunset −20m (no location) ±10m — on");
    assert.equal(label("en-US", sunset, { location: {}, sun: { sunset: null } }), "Daily sunset −20m ±10m — on");
  });
  it("offers sun times and a location settings dialogue", () => {
    const html = uiPageHtml();
    assert.match(html, /<option value="sunset">/);
    assert.match(html, /id="schedule-offset"/);
    assert.match(html, /id="show-settings"/);
    assert.match(html, /id="settings-dialog"/);
    assert.match(html, /openstreetmap\.org\/copyright/);
  });
  it("offers edit and cancel for schedule entries", () => {
    const html = uiPageHtml();
    assert.match(html, /edit\.textContent = "Edit"/);
    assert.match(html, /id="schedule-cancel"/);
  });
  it("contains a rename form that calls the name route", () => {
    const html = uiPageHtml();
    assert.match(html, /id="rename-form"/);
    assert.match(html, /id="rename-input"/);
    assert.match(html, /"\/name"/);
    assert.match(html, /msg\.renamed/);
  });
  it("bakes in no device names or credentials", () => {
    const html = uiPageHtml();
    assert.doesNotMatch(html, /plug1|seed-switch|password/i);
  });
  it("shows the service name in the title and heading", () => {
    const html = uiPageHtml({ name: "Home" });
    assert.match(html, /<title>Home<\/title>/);
    assert.match(html, /<h1>Home<\/h1>/);
  });
  it("links to the other services", () => {
    const html = uiPageHtml({ links: [{ name: "Cottage", url: "http://10.0.0.4:3000/" }] });
    assert.match(html, /<nav[^>]*><a href="http:\/\/10\.0\.0\.4:3000\/">Cottage<\/a><\/nav>/);
  });
  it("omits the nav without links", () => {
    assert.doesNotMatch(uiPageHtml(), /<nav/);
  });
  it("escapes names and URLs", () => {
    const html = uiPageHtml({ name: "<b>&", links: [{ name: "<i>", url: 'http://h/?a="&b' }] });
    assert.match(html, /<h1>&lt;b&gt;&amp;<\/h1>/);
    assert.match(html, /href="http:\/\/h\/\?a=&quot;&amp;b">&lt;i&gt;</);
  });
  it("offers a theme choice and takes every color from the theme variables", () => {
    const html = uiPageHtml();
    assert.match(html, /<select id="theme-select"/);
    const rules = html.match(/<style>([\s\S]*?)<\/style>/)[1].replace(/:root[^{]*\{[^}]*\}/g, "");
    assert.doesNotMatch(rules, /#[0-9a-f]{3,6}\b(?=[;}])/i);
  });
  it("gives each device row a drag handle with arrow-key support", () => {
    const html = uiPageHtml();
    assert.match(html, /handle\.className = "handle"/);
    assert.match(html, /"ArrowUp"/);
    assert.match(html, /touch-action:none/);
  });
  it("device rows are keyboard operable", () => {
    const html = uiPageHtml();
    assert.match(html, /var name = document\.createElement\("button"\)/);
    assert.match(html, /name\.type = "button"/);
    assert.match(html, /name\.textContent = t\.id/);
    assert.match(html, /name\.addEventListener\("click", function \(\) \{ openDialog\(t\.id\); \}\)/);
  });
  it("shows a heartbeat dot right of the network name", () => {
    const html = uiPageHtml({ name: "Home" });
    assert.match(html, /<h1>Home<\/h1>\s*<span id="heartbeat"/);
  });
  it("marks the heartbeat fresh within five minutes and stale after", () => {
    const html = uiPageHtml();
    assert.match(html, /msg\.heartbeat/);
    assert.match(html, /5 \* 60 \* 1000/);
    assert.match(html, /heartbeatEl/);
    assert.match(html, /fresh/);
    assert.match(html, /stale/);
  });
});

describe("parseLinks", () => {
  it("returns no links for an unset or blank value", () => {
    assert.deepEqual(parseLinks(undefined), []);
    assert.deepEqual(parseLinks(" "), []);
  });
  it("parses comma-separated name=url pairs", () => {
    assert.deepEqual(parseLinks("Home=http://192.168.1.2:3000, Spring Cottage=http://10.0.0.4:3000/?a=b"), [
      { name: "Home", url: "http://192.168.1.2:3000/" },
      { name: "Spring Cottage", url: "http://10.0.0.4:3000/?a=b" },
    ]);
  });
  it("rejects entries without a name or an http(s) URL", () => {
    for (const bad of ["Home", "=http://h", "Home=", "Home=h:3000", "Home=javascript:alert(1)"]) {
      assert.throws(() => parseLinks(bad), /SERVICE_LINKS/, bad);
    }
  });
});
