// 首頁檢查：卡片連結、GH 對應表、Worker 路由要一致；站內頁與下載檔要存在；搜尋清單格式正確；複製失敗不可報成功。
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { LINE, calcList } from "../tools/sync-calc.mjs";

const at = p => fileURLToPath(new URL("../" + p, import.meta.url));
const read = p => fs.readFileSync(at(p), "utf8");
const md5 = p => createHash("md5").update(fs.readFileSync(at(p))).digest("hex");

const html = read("index.html");
const worker = read("worker/worker.js");
const KIWI = "https://er.kiwi-ai.uk/";
const SITE = "https://xyzkiwi.github.io/ed-tools/";
// 僅存在於 er.kiwi-ai.uk 邊緣服務（需密碼登入、無 GitHub Pages 鏡像）的連結
const ER_ONLY = new Set([
  "https://er.kiwi-ai.uk/audit/",
  "https://er.kiwi-ai.uk/audit/rules",
]);
const GH = Object.fromEntries(
  [.../const GH = \{([\s\S]*?)\n  \};/.exec(html)[1].matchAll(/"([^"]+)": "([^"]+)"/g)].map(m => [m[1], m[2]]),
);
const hrefs = [...html.matchAll(/<a\b[^>]*?href="([^"]+)"/g)].map(m => m[1].replace(/&amp;/g, "&"));
const cards = [...new Set(hrefs.filter(h => h.startsWith(KIWI) && !ER_ONLY.has(h)))];

test("每個 er.kiwi-ai.uk 卡片連結在 GH 表都有對應，GH 表也沒有多餘項目", () => {
  assert.ok(cards.length > 10);
  assert.deepEqual([...cards].sort(), Object.keys(GH).sort());
});

test("工具短路徑都有 Worker 路由，且指向同一個 GitHub 網址", () => {
  const tools = cards.filter(h => h.endsWith("/"));
  assert.ok(tools.length >= 6);
  for (const h of tools) {
    const path = "/" + h.slice(KIWI.length, -1);
    assert.ok(worker.includes(`"${path}": "${GH[h].slice(0, -1)}"`), `worker.js 缺 ${path}`);
  }
});

test("站內頁與下載檔都存在，兩個下載位置的檔案相同", () => {
  for (const h of hrefs.filter(h => !/^(https?:|#|data:|mailto:)/.test(h))) {
    const p = h.split(/[?#]/)[0];
    assert.ok(fs.existsSync(at(p.endsWith("/") ? p + "index.html" : p)), `缺檔案 ${p}`);
  }
  for (const [from, to] of Object.entries(GH)) {
    if (!to.startsWith(SITE)) continue;
    const p = to.slice(SITE.length);
    assert.ok(fs.existsSync(at(p)), `缺檔案 ${p}`);
    const root = from.slice(KIWI.length);
    if (fs.existsSync(at(root))) assert.equal(md5(root), md5(p), `${root} 與 ${p} 內容不同`);
  }
});

test("計算機搜尋清單：數量與卡片說明一致，每項都有名稱、分科與直達連結", () => {
  const list = JSON.parse(LINE.exec(html)[0].replace(/^  const CALC = /, "").replace(/;$/, ""));
  assert.equal(list.length, Number(/(\d+) 個評分／公式／決策規則/.exec(html)[1]));
  for (const c of list) {
    assert.ok(c.n && c.c);
    assert.match(c.p, /^calc-[\w-]+\.html#calc-[\w.-]+$/);
  }
  assert.equal(new Set(list.map(c => c.p)).size, list.length);
});

test("calcList 讀得出中英文名、分科與直達連結", () => {
  const src = '<a class="card" href="calc-a.html"><h2>外傷<span class="n">1 項</span></h2></a>' +
    '<script type="application/json" id="ui-calcs">[["calc-a.html","x-y","X Y","某評分"],["calc-a.html","z","Z","","別名"]]</script>';
  assert.deepEqual(calcList(src), [
    { n: "某評分", e: "X Y", c: "外傷", p: "calc-a.html#calc-x-y" },
    { n: "Z", e: "", c: "外傷", p: "calc-a.html#calc-z", k: "別名" },
  ]);
});

test("癲癇重積：複製失敗時不可顯示已複製", () => {
  const fn = /function fallbackCopy\(text\) \{[\s\S]*?\n\}/.exec(read("se/index.html"))[0];
  const run = exec => {
    const shown = [];
    const document = {
      createElement: () => ({ select() {} }),
      body: { appendChild() {}, removeChild() {} },
      execCommand: exec,
    };
    vm.runInNewContext(fn + "\nfallbackCopy('x')", { document, showToast: m => shown.push(m) });
    return shown;
  };
  assert.match(run(() => true).join(), /已複製/);
  for (const bad of [() => false, () => { throw new Error("denied"); }]) {
    const m = run(bad);
    assert.equal(m.length, 1);
    assert.match(m[0], /複製失敗/);
    assert.doesNotMatch(m[0], /✅|已複製/);
  }
});
