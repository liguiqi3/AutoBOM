# InteractiveHtmlBom 查看器上游文件（原样入库）

本目录下的文件取自 openscopeproject/InteractiveHtmlBom 的 `v2.12.0` 标签，一个字节未改。
AutoBOM 的「BOM焊接」功能把它们作为静态资源提供（`/vendor/ibom-v2.12.0/…`），由自己的模板
页面注入 `pcbdata` 与 `config` 后调用（见 `apps/web/src/modules/solder/services/viewerTemplate.ts`）。

- 上游仓库：<https://github.com/openscopeproject/InteractiveHtmlBom>
- 版本标签：`v2.12.0`
- 许可证：MIT（全文见本目录 `LICENSE`，版权归 qu1ck / InteractiveHtmlBom 作者所有）
- 首次取回日期：2026-12-19
- 取回方式：`pnpm --dir apps/web vendor:ibom`（脚本 `apps/web/scripts/vendor-ibom.mjs`，
  按标签重新下载并逐文件核对 SHA-256；守护用例 `src/lib/vendorIbom.test.ts` 核对入库文件与下表一致）

第三方组件（随上游一并入库，均按其原始许可分发）：

- `split.js`：Split.js v1.3.5，MIT（文件头部有声明）
- `lz-string.js`：LZ-String，WTFPL v2（文件头部有声明）
- `pep.js`：PEP v0.4.3（Pointer Events Polyfill），MIT（文件头部有声明）

| 文件 | 来源路径（相对仓库根） | SHA-256 |
| --- | --- | --- |
| `ibom.html` | `InteractiveHtmlBom/web/ibom.html` | `0edd02e22fe0e6da26e1d14958379fcadedc66b6c5b91905f8bf0460747ba7e8` |
| `ibom.js` | `InteractiveHtmlBom/web/ibom.js` | `bca82ea8f03806a052d3dfbe4e4077a0e107b9befe56e00b143fb1ad67ff4e89` |
| `render.js` | `InteractiveHtmlBom/web/render.js` | `155f66b3c2133c75af43821dec252b451446ab8d71faabf5a49899f3ca8b753d` |
| `util.js` | `InteractiveHtmlBom/web/util.js` | `425af0c522d1ecf96eb6673a18b812611974a3c4e102b26d4faae5f77e0a2c36` |
| `split.js` | `InteractiveHtmlBom/web/split.js` | `8e0559a40b2bf90177d1307609bc871478fe8fe0516a7fdc7164eb4135e419e0` |
| `table-util.js` | `InteractiveHtmlBom/web/table-util.js` | `09edc27cf29c01a17ba87544cbaa372e04e6478a612dbfcf65fab19b83376d27` |
| `pep.js` | `InteractiveHtmlBom/web/pep.js` | `1231c078c274ce41eab3fe1bed0dd74d6227a1c7da662cd9511b16fcfb6746bd` |
| `lz-string.js` | `InteractiveHtmlBom/web/lz-string.js` | `4c97278bcc84678543593c2a8c9db77d0ae7ec30984a37727788e251afc03d92` |
| `ibom.css` | `InteractiveHtmlBom/web/ibom.css` | `fde125eec88c19e092623c07ce8ad6a0780f2a21046e886677c0ff049b8c784c` |
| `LICENSE` | `LICENSE` | `e959bda26bfa9254a43968cb96298f94aa672d3a30726d42914a4cd3bc83dd86` |
