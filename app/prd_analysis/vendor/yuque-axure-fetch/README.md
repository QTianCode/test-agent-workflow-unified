# yuque-axure-fetch（vendored，获取层）

从语雀 PRD 在线预览链接获取内嵌的 Axure 原型并镜像为本地静态文件，供
`1-prd-analysis/prd_normalize.py` 归一化。**本包只负责"获取"，不做任何渲染产物**
（原包的 navigation.html / 拖拽脚本 / 文本抽取 / HTML 报告均已裁剪）。

## 来源与许可

Vendored from `@rrzu-skill/rrzu-yuque-axure-html-reader` v1.0.1
（MIT 许可，作者 zhangwenquan，registry: https://fe.rrzu.com/npm）。
原仓库位于本机 `D:/Work/rrzu-yuque-axure-html-reader/`。

| 脚本 | 原样 / 裁剪 | 说明 |
|---|---|---|
| `scripts/cdp-proxy.mjs` | 原样 | 本机 Chrome/Edge 的 CDP HTTP 代理（借已登录态） |
| `scripts/check-browser-access.mjs` | 原样 | 环境自检：Node 版本、调试端口发现、拉起代理 |
| `scripts/resolve-yuque-axure-index.mjs` | 原样 | 语雀预览页 → 真实 `axure.nlark.com` index.html |
| `scripts/mirror-axure-html.mjs` | **裁剪** | 去掉 navigation.html / 拖拽脚本注入 / extracted-text |

升级原包时注意：不要整包覆盖，需保留本目录的裁剪版与说明。

## 用法（由 `1-prd-analysis/prd_fetch.py` 编排，一般不直接调用）

前置条件：本机 Chrome/Edge 已登录语雀，并开启远程调试
（`chrome://inspect/#remote-debugging` 或 `edge://inspect/#remote-debugging`
勾选 Allow remote debugging）。

**输入链接优先级（实测）**：

1. **preview 链接最稳**：`https://<空间>.yuque.com/preview/yuque/0/<年>/rp/<id>/<file>.rp?...`
   （语雀文档 .rp 附件卡右上角「眼睛」图标打开后复制地址栏）。该页直接嵌入
   Axure iframe，一次命中。
2. Axure `index.html` 直链：同样稳定。
3. 文档页链接（`?singleDoc`）：.rp 卡预览 iframe 懒加载，后台标签滚动不保证
   挂载，不稳定。resolve 脚本已内置「滚动 localdoc 卡片 + 同源 office 包装页
   两层提取」作为尽力而为的兜底。

```bash
# 从语雀预览链接一步到位（解析 + 镜像）
node 1-prd-analysis/vendor/yuque-axure-fetch/scripts/mirror-axure-html.mjs \
  --preview-url "https://xxx.yuque.com/preview/yuque/..." \
  --browser auto --output-dir requirements/REQ-xxx/source/prd

# 已有真实 Axure index.html 时
node 1-prd-analysis/vendor/yuque-axure-fetch/scripts/mirror-axure-html.mjs \
  --index-url "https://axure.nlark.com/prod/axure/<id>/index.html" \
  --output-dir requirements/REQ-xxx/source/prd
```

通过统一 Python 入口抓取新需求时，`--req` 只填写名称 suffix，例如
`order_lock`；入口会生成 `REQ-YYYYMMDD-order_lock` 作为需求目录和 manifest ID。

产物（`<output-dir>/`）：

- 各 Axure 页面 HTML（如 `榜单.html`、`页面_1.html`）
- `files/<page>/data.js` —— `prd_normalize.py` Axure 分支需要的坐标数据
- `data/document.js`、`resources/...`、图片等静态资源
- `mirror-manifest.txt` —— 完整性清单，交付前必须 `missing_html_refs=0`

## 运行要求

- Node.js ≥ 22（用原生 fetch / WebSocket）
- 端口冲突时用环境变量 `CDP_PROXY_PORT` 换端口；`YUQUE_CDP_BROWSER=chrome|edge` 指定浏览器
