# 报价单 PDF 用的字体

导出报价单 PDF 时嵌入的字体。PDF 只嵌入文件里实际用到的字，一份报价单通常只有几十 KB；这里的字体文件只在生成 PDF 时读取。

| 文件 | 是什么 | 用途 |
| --- | --- | --- |
| `NotoSansCJKsc-Regular.otf` | 思源黑体（Noto Sans CJK SC Regular，2.004） | 主字体：汉字、假名、谚文、拉丁字母与常用符号 |
| `NotoSans-Regular.ttf` | Noto Sans Regular | 兜底：主字体没有的字符（`Ł`、`İ`、`ş` 这类拉丁扩展字母，`₹` 这类货币符号） |

两份字体都按 SIL Open Font License 1.1 提供，可以随软件分发、可以嵌入生成的文件；许可全文在同目录的 `LICENSE-OFL-NotoSansCJK.txt` 与 `LICENSE-OFL-NotoSans.txt` 里（原样取自上游）。

## 来源与校验和

| 文件 | 取自 | 字节数 | SHA-256 |
| --- | --- | --- | --- |
| `NotoSansCJKsc-Regular.otf` | <https://github.com/notofonts/noto-cjk>（`Sans/OTF/SimplifiedChinese/`） | 16,437,364 | `2c76254f6fc379fddfce0a7e84fb5385bb135d3e399294f6eeb6680d0365b74b` |
| `NotoSans-Regular.ttf` | <https://github.com/notofonts/noto-fonts>（`hinted/ttf/NotoSans/`） | 569,208 | `b85c38ecea8a7cfb39c24e395a4007474fa5a4fc864f6ee33309eb4948d232d5` |

版权声明以字体文件里的元数据为准：Noto Sans CJK 是 © 2014-2021 Adobe，Noto Sans 是 Copyright 2018 The Noto Project Authors。

## 为什么要把字体带在仓库里

PDF 不嵌入字体时，显示效果取决于打开它的那台机器装了什么字体，缺字的会显示成空白或方块。把字体带在应用里，任何部署方式下导出的 PDF 都不缺字、各处输出一致；代价是仓库多出约 17 MB。生成代码在 `src/lib/pdf/`，报价单的内容在 `src/modules/quotation/services/exportPdf.ts`。

更新字体时两个文件一起核对：换完重新生成校验和，并跑 `src/lib/pdf/` 下与 `exportPdf` 的用例（它们会核对六种界面语言用到的文字在主字体里不缺字）。
