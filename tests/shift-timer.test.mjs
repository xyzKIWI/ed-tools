// 上班計時：時間加總、復原、存檔清理與「不收病人資料、不連外」
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const html = fs.readFileSync(fileURLToPath(new URL("../shift-timer.html", import.meta.url)), "utf8");
const core = /\/\* core:start[\s\S]*?\/\* core:end \*\//.exec(html)[0];
const ctx = vm.createContext({});
vm.runInContext(core + "\nthis.x = { CATS, totals, sumAll, report, tap, clean };", ctx);
const { CATS, totals, sumAll, report, tap, clean } = ctx.x;
const plain = v => JSON.parse(JSON.stringify(v));
const M = 60000, T0 = Date.UTC(2027, 0, 1, 15, 0); // 台北 23:00，跨午夜

const A = { ev: [["看病人", T0], ["打病歷", T0 + 30 * M], ["暫停", T0 + 90 * M], ["看病人", T0 + 100 * M]], end: T0 + 120 * M };

test("七個分類", () => assert.deepEqual(plain(CATS), ["看病人", "打病歷", "查資料", "聯絡", "等待", "交班", "行政"]));

test("各項時間加總，休息不算工作，跨午夜也對", () => {
  const t = totals(A, 0);
  assert.equal(t.ms["看病人"], 50 * M);
  assert.equal(t.ms["打病歷"], 60 * M);
  assert.equal(t.work, 110 * M);
  assert.equal(t.pause, 10 * M);
  assert.equal(t.n["看病人"], 2);
  assert.deepEqual([t.maxCat, t.max], ["打病歷", 60 * M]);
});

test("還沒結束的班用現在時間算；時鐘倒退不會出現負數", () => {
  const s = { ev: [["聯絡", T0]], end: null };
  assert.equal(totals(s, T0 + 5 * M).work, 5 * M);
  assert.equal(totals(s, T0 - 5 * M).work, 0);
});

test("同一項連點不重複記", () => {
  const s = { ev: [], end: null };
  assert.equal(tap(s, "等待", T0), true);
  assert.equal(tap(s, "等待", T0 + M), false);
  assert.equal(tap(s, "交班", T0 + 2 * M), true);
  assert.equal(s.ev.length, 2);
});

test("多班加總與複製文字", () => {
  assert.equal(sumAll([A, A], 0).work, 220 * M);
  const r = report([A, A], 0);
  assert.match(r, /共 2 班，工作 3 時 40 分/);
  assert.match(r, /打病歷\t120 分\t55%\t2 次/);
  assert.match(r, /最長一段：打病歷 1 時 0 分/);
});

test("存檔壞掉時只丟壞的班別", () => {
  for (const bad of [null, 1, "x", {}, { done: 3 }]) assert.deepEqual(plain(clean(bad)), { cur: null, done: [] });
  const d = clean({ cur: { ev: [] }, done: [A, { ev: [["亂寫", 1]], end: 2 }, { ev: [["行政", 1]] }] });
  assert.equal(d.cur, null);
  assert.equal(d.done.length, 1);
});

test("沒有可輸入文字的欄位，也不連外", () => {
  assert.doesNotMatch(html, /<input|contenteditable|fetch\(|XMLHttpRequest|sendBeacon|WebSocket/);
  assert.match(html, /<textarea id="out" readonly/);
  assert.match(html, /default-src 'none'/);
});
