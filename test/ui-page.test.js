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
    assert.match(html, /\/events/);
  });
  it("bakes in no device names or credentials", () => {
    const html = uiPageHtml();
    assert.doesNotMatch(html, /plug1|seed-switch|password/i);
  });
});
