// Fails if the built single-file app references any remote resource.
import { readFileSync, readdirSync } from "node:fs";

const files = readdirSync("dist");
if (files.length !== 1 || files[0] !== "index.html") {
  console.error(`dist/ must contain only index.html, found: ${files.join(", ")}`);
  process.exit(1);
}
const html = readFileSync("dist/index.html", "utf8");
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
// Plain navigation links the player can click are allowed: they load nothing on their own.
const NAV_LINKS = ["https://github.com/Dobbs3313/rackline-ops"];
let scanned = html;
for (const url of NAV_LINKS) {
  for (const quote of ['"', "'"]) {
    scanned = scanned.replace(new RegExp(`href\\s*=\\s*${quote}${escapeRegExp(url)}${quote}`, "g"), "");
  }
}
// Remote loads: src/href/url()/import/fetch pointing at http(s) or protocol-relative URLs.
const pattern = /(?:src|href)\s*=\s*["'](?:https?:)?\/\/|url\(\s*["']?(?:https?:)?\/\/|import\s*\(?\s*["'](?:https?:)?\/\/|fetch\(\s*["'](?:https?:)?\/\//gi;
const hits = scanned.match(pattern) ?? [];
if (hits.length) {
  console.error(`Found ${hits.length} remote reference(s):`, [...new Set(hits)].slice(0, 10));
  process.exit(1);
}
console.log(`OK: dist/index.html is self-contained (${(html.length / 1024).toFixed(0)} KiB)`);
