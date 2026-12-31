#!/usr/bin/env node
// 把計算機清單（名稱＋直達連結）從 calc 專案同步到首頁搜尋。
//   node tools/sync-calc.mjs           寫入 index.html
//   node tools/sync-calc.mjs --check   只檢查，不同步時 exit 1
// 預設讀旁邊的 ../calc/index.html；沒有那個資料夾時讀線上版。
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const at = p => fileURLToPath(new URL(p, import.meta.url));
const LIVE = "https://xyzkiwi.github.io/calc/";

export const LINE = /^  const CALC = \[.*\];$/m;

// rows：[檔名, slug, 英文名, 中文名, 搜尋別名（可省略）]；分科名稱取自 calc 入口頁的分類卡
export function calcList(html) {
  const rows = JSON.parse(/id="ui-calcs">([\s\S]*?)<\/script>/.exec(html)[1]);
  const cats = Object.fromEntries(
    [...html.matchAll(/href="(calc-[\w-]+\.html)"><h2>([^<]+)</g)].map(m => [m[1], m[2].trim()]),
  );
  return rows.map(([p, s, en, zh, k]) => {
    if (!cats[p]) throw new Error(`calc 入口頁找不到 ${p} 的分類卡`);
    return { n: zh || en, e: zh ? en : "", c: cats[p], p: `${p}#calc-${s}`, ...(k ? { k } : {}) };
  });
}

export const render = html => `  const CALC = ${JSON.stringify(calcList(html)).replace(/</g, "\\u003c")};`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const local = at("../../calc/index.html");
  const src = fs.existsSync(local) ? fs.readFileSync(local, "utf8") : await (await fetch(LIVE)).text();
  const file = at("../index.html");
  const before = fs.readFileSync(file, "utf8");
  if (!LINE.test(before)) throw new Error("index.html：找不到 const CALC 那一行");
  const after = before.replace(LINE, () => render(src));
  if (after === before) console.log("計算機清單已同步");
  else if (process.argv.includes("--check")) {
    console.error("計算機清單與 calc 不同步，請執行 node tools/sync-calc.mjs");
    process.exit(1);
  } else {
    fs.writeFileSync(file, after);
    console.log("已更新計算機清單");
  }
}
