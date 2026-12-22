// Category sections on the customer table menu: items group under
// headings by their Google Sheet category, in sheet order of first
// appearance, with chips filter; sold-out/photo/veg handling preserved.
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import assert from "node:assert/strict";

const src = await readFile(new URL("../public/table.js", import.meta.url), "utf8");

const els = {};
const el = (sel) => (els[sel] ??= {
  innerHTML: "", textContent: "", value: "", disabled: false,
  classList: { toggle() {}, contains: () => false },
  addEventListener() {},
});
const sampleMenu = [
  { id: "a", name: "Paneer Tikka", price: 299, category: "Starters", veg: true, photo_url: "https://example.com/a.jpg", description: "x" },
  { id: "b", name: "Butter Chicken", price: 349, category: "Mains", veg: false, description: "y" },
  { id: "c", name: "Chicken Tikka", price: 329, category: "Starters", veg: false, available: false, description: "z" },
  { id: "d", name: "Gulab Jamun", price: 99, category: "Desserts", veg: true, description: "w" },
  { id: "e", name: "Mystery", price: 10, category: "", description: "v" },
];
const ctx = vm.createContext({
  document: { querySelector: el, addEventListener() {} },
  location: { pathname: "/table/1", search: "" },
  sessionStorage: { setItem() {} },
  fetch: async () => ({ json: async () => ({ menu: sampleMenu, tableCount: 8 }) }),
  console,
});
vm.runInContext(src + "\n;globalThis.__groupByCategory = groupByCategory;", ctx);
await new Promise((r) => setTimeout(r, 20)); // let init() render

// Grouping: first-appearance order, interleaved items reunited, blank -> Menu.
const groups = ctx.__groupByCategory(sampleMenu);
// (spread into local arrays: vm-realm arrays fail deepStrictEqual prototypes)
assert.deepEqual([...groups.map((g) => g.name)], ["Starters", "Mains", "Desserts", "Menu"]);
assert.deepEqual([...groups[0].items.map((i) => i.id)], ["a", "c"]);

// Rendered sections: headings in order, chips include every category.
const html = els["#menu"].innerHTML;
const headingAt = (name) => html.indexOf(`<h2>${name}</h2>`);
assert.ok(headingAt("Starters") > -1 && headingAt("Starters") < headingAt("Mains"));
assert.ok(headingAt("Mains") < headingAt("Desserts") && headingAt("Desserts") < headingAt("Menu"));
assert.match(html, /menu-section/);
assert.match(els["#chips"].innerHTML, /data-cat="All"/);
assert.match(els["#chips"].innerHTML, /data-cat="Starters"/);
assert.match(els["#chips"].innerHTML, /data-cat="Desserts"/);

// Preserved handling: photo, veg/non-veg, sold-out pill without Add.
assert.match(html, /example\.com\/a\.jpg/);
assert.match(html, /● VEG/);
assert.match(html, /● NON-VEG/);
assert.match(html, /Sold out/);
assert.ok(!html.includes('data-add="c"'), "sold-out item must not have Add button");
assert.ok(html.includes('data-add="a"'));

console.log("categories.test.mjs: all checks passed");
