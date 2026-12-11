// index.html as the server sends it: link previews need absolute URLs, and fonts are self-hosted
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { indexHtml } from "../server/app.ts";

const raw = readFileSync("web/index.html", "utf8");

test("og:image becomes absolute and og:url appears when PUBLIC_URL is set", () => {
  const html = indexHtml(raw, "https://shukach.example/");
  assert.match(html, /<meta property="og:image" content="https:\/\/shukach\.example\/og\.png" \/>/);
  assert.match(html, /<meta property="og:url" content="https:\/\/shukach\.example\/" \/>/);
  assert.equal((html.match(/og:url/g) ?? []).length, 1);
});

test("without PUBLIC_URL (or with junk in it) the page is left as built", () => {
  assert.equal(indexHtml(raw, undefined), raw);
  assert.equal(indexHtml(raw, ""), raw);
  assert.equal(indexHtml(raw, "javascript:alert(1)"), raw);
});

test("PUBLIC_URL is escaped inside the attribute", () => {
  const html = indexHtml(raw, 'https://x.example/"><script>');
  assert.doesNotMatch(html, /"><script>/);
  assert.match(html, /x\.example\/&quot;&gt;&lt;script&gt;\/og\.png/);
});

test("the page has the preview tags and no Google Fonts", () => {
  for (const p of ["og:title", "og:description", "og:image", "og:image:width", "og:locale"]) assert.match(raw, new RegExp(`property="${p}"`));
  assert.match(raw, /name="twitter:card" content="summary_large_image"/);
  assert.doesNotMatch(raw, /fonts\.(googleapis|gstatic)\.com/);
});
