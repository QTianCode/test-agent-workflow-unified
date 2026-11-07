#!/usr/bin/env node
/**
 * 1-prd-analysis/axure_dump.js — 执行 Axure data.js，提取元件的 type / location / size。
 *
 * 背景：Axure 导出的 HTML 里，元件「文字」在 HTML 的 <div id="uN_text"> 中，
 * 而「位置坐标」在 files/<page>/data.js（混淆 JS）里。两者靠 uN 索引对应。
 * 本脚本用 Node 执行 data.js，把每个元件的 type 与坐标输出为 JSON，供 prd_normalize.py 还原阅读顺序。
 *
 * 用法：node 1-prd-analysis/axure_dump.js <data.js 路径>
 * 输出：JSON 数组 [{type, x, y, w, h}, ...]（顺序与 HTML 里 div#uN 的 N 一致）
 */

const fs = require("fs");

const dataJsPath = process.argv[2];
if (!dataJsPath) {
  console.error("用法: node 1-prd-analysis/axure_dump.js <data.js 路径>");
  process.exit(2);
}

let code;
try {
  code = fs.readFileSync(dataJsPath, "utf8").replace(/^\uFEFF/, "");
} catch (e) {
  console.error("读取 data.js 失败：", e.message);
  process.exit(2);
}

global.$axure = {
  loadCurrentPage: (obj) => {
    global.__axurePage = obj;
  },
};

try {
  // data.js 是「$axure.loadCurrentPage((function(){...})())」形式，直接 eval 即可
  (0, eval)(code);
} catch (e) {
  console.error("执行 data.js 失败：", e.message);
  process.exit(1);
}

const objs =
  global.__axurePage &&
  global.__axurePage.page &&
  global.__axurePage.page.diagram &&
  global.__axurePage.page.diagram.objects;

if (!Array.isArray(objs)) {
  console.error("未在 data.js 中找到 diagram.objects");
  process.exit(1);
}

const paths = (global.__axurePage && global.__axurePage.objectPaths) || {};

function cellInfo(c) {
  const cp = paths[c.id];
  const cl = c.style && c.style.location;
  const cs = c.style && c.style.size;
  return {
    scriptId: cp && cp.scriptId ? cp.scriptId : null,
    x: cl ? cl.x : 0,
    y: cl ? cl.y : 0,
    w: cs ? cs.width : null,
    h: cs ? cs.height : null,
  };
}

// 递归展开 layer/group（组合，如弹窗），返回叶子对象的扁平列表（坐标已为绝对坐标）
function flattenLayer(o) {
  if (o.type === "layer" || o.type === "group") {
    const children = o.objs || o.objects || [];
    return children.flatMap(flattenLayer);
  }
  const p = paths[o.id];
  const cl = o.style && o.style.location;
  const cs = o.style && o.style.size;
  return [{
    scriptId: p && p.scriptId ? p.scriptId : null,
    type: o.type || null,
    x: cl ? cl.x : null,
    y: cl ? cl.y : null,
    w: cs ? cs.width : null,
    h: cs ? cs.height : null,
  }];
}

const out = objs.map((o) => {
  const p = paths[o.id];
  const row = {
    scriptId: p && p.scriptId ? p.scriptId : null,
    type: o.type || null,
    x: o.style && o.style.location ? o.style.location.x : null,
    y: o.style && o.style.location ? o.style.location.y : null,
    w: o.style && o.style.size ? o.style.size.width : null,
    h: o.style && o.style.size ? o.style.size.height : null,
  };
  // table：展开单元格网格（cell 的 x/y 相对表格）
  if (o.type === "table" && Array.isArray(o.objects)) {
    row.cells = o.objects.map(cellInfo);
  }
  // layer/group：递归展开叶子对象（弹窗内容）
  if (o.type === "layer" || o.type === "group") {
    row.children = flattenLayer(o);
  }
  return row;
});

process.stdout.write(JSON.stringify(out));
