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
    const source = uiPageHtml().match(/var DAY_LABELS = .*;|function (formatTime|entryLabel)\([\s\S]*?\n    \}/g).join("\n");
    const label = (locale, entry) => {
      class LocaleDate extends Date {
        toLocaleTimeString(_, options) { return super.toLocaleTimeString(locale, options); }
      }
      return new Function("Date", `${source}\nreturn entryLabel;`)(LocaleDate)(entry).replace(/\u202f/g, " ");
    };
    const evening = { repeat: "daily", time: "22:58", action: "on" };
    assert.equal(label("en-US", evening), "Daily 10:58 PM — on");
    assert.equal(label("en-GB", evening), "Daily 22:58 — on");
    assert.equal(
      label("en-US", { repeat: "weekly", day: "mon", time: "07:05", action: "off", jitterMinutes: 15 }),
      "Mon 7:05 AM ±15m — off",
    );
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
  it("device rows are keyboard operable", () => {
    const html = uiPageHtml();
    assert.match(html, /var name = document\.createElement\("button"\)/);
    assert.match(html, /name\.type = "button"/);
    assert.match(html, /name\.textContent = t\.id/);
    assert.match(html, /name\.addEventListener\("click", function \(\) \{ openDialog\(t\.id\); \}\)/);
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
