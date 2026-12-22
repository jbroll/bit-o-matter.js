import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { uiPageHtml } from "../lib/ui-page.js";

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
  it("device rows are keyboard operable", () => {
    const html = uiPageHtml();
    assert.match(html, /var name = document\.createElement\("button"\)/);
    assert.match(html, /name\.type = "button"/);
    assert.match(html, /name\.textContent = t\.id/);
    assert.match(html, /name\.addEventListener\("click", function \(\) \{ openDialog\(t\.id\); \}\)/);
  });
});
