# 枝间 · Writing Map

连接 Markdown 笔记与 PDF 参考资料的本地优先思维地图 Demo。文件保持独立，JSON 保存它们之间的关系。

[打开 Demo](https://windsweeps.github.io/zhijian-writing-map/)

公开网页从空白工程开始，只展示功能介绍，不附带个人草稿或示例作品。

## 功能

- 三栏工作区：拖动边条或用方向键调节左右栏宽，双击边条或按 Enter 恢复默认；小屏切换面板
- 浅色和深色外观，外观与栏宽保存在当前浏览器或桌面应用
- Markdown 源码编辑与预览：标题、表格、列表、本地图片和文件链接，以及离线行内与块级数学公式
- PDF 内嵌阅读、翻页及指定页引用；保留 PDF 原始字节
- 节点拖动、键盘移动、父子层级、分支颜色继承及下级覆盖
- 显式关联、关系名称、双向引用列表和文档旁注；脑图连线标签自动沿曲线避重，支持沿曲线拖动微调、键盘方向键调整，双击或按 Enter 恢复自动避让
- 阅读栏可折叠批注，支持从 Markdown 选区摘录、记录 PDF 页码并跳转、回应批注并自动折叠，在线性视图中也可展开阅读与回应
- Map／线性阅读切换；拖动画布空白处平移，支持自动整理布局和调整图间距
- 直接打开／保存本地工程文件夹，或导入／导出便携工程 ZIP
- 缺失文件提示、非法工程校验、未保存修改提醒；不自动覆盖缺失正文

## 开始使用

1. 点击“新建笔记”或“导入”选择 `.md`、`.pdf`，也可打开已有文件夹或 ZIP。
2. 点击文件或节点，在右侧编辑 Markdown、阅读 PDF。
3. 在“关联”中选择父节点、颜色及目标文件；PDF 关联可以指定页码。
4. 点击“保存”写入本地文件夹；“导出工程”下载包含完整工程文件的 ZIP。

没有 `workspace.json` 的文件夹会自动发现 Markdown／PDF，并从 Markdown 相对链接建立初始关联。存在清单时以清单中的节点与关系为准。

Markdown 中可直接写文件链接，例如 `[资料第 3 页](../sources/reference.pdf#page=3)`；图片使用 `![图](../assets/image.png)`。链接路径相对当前 Markdown 文件，`/assets/image.png` 相对工程根目录。

用 `$...$` 写行内公式，用独占一行的 `$$` 包围块级公式。文献节点支持在 `workspace.json` 中填写 `citeKey` 和 `bib`，然后在正文使用 `[文献第 3 页](cite:Study2026#page=3)`。PDF 阅读区会显示文献键、作者、年份、期刊和 DOI。在自动发现文件的工作区中，命中的引用也会出现在地图及双向关联列表。

## 本地工作区格式

工程使用 `workspace.json` v2，目录可自行组织：

```text
workspace.json
content/
  note.md
sources/
  reference.pdf
assets/
  reference-image.png
```

`workspace.json` 保存工程名称、节点 ID／标题／文件路径／坐标／父节点／颜色／阅读页码／旁注、批注及单条折叠状态、引用关系、独立资源清单和视图设置。Markdown 正文、PDF 和图片保持为普通文件。再次打开文件夹或 ZIP 即可恢复。

保存不删除目录中的其他文件；移除节点也保留原文件。ZIP 包含工程管理的文档及资源，不打包所选目录中无关的其他文件。旧版 v1 工程可读取，保存时升级为 v2；旧引用、摘录和配图路径保留在节点旁注中。

缺少节点文件或清单中的资源时，保存／导出会停止并说明缺失项。补回文件后重新打开工程即可。保存完成后才显示已保存；文件系统中途写入失败会报告错误，不能保证多个文件同时回滚。

Chrome／Edge 可通过 HTTPS 或 localhost 直接读写用户选择的文件夹。不支持目录写入的浏览器使用文件夹导入和 ZIP 导出。授权来自浏览器的文件选择器。

工程在浏览器内处理，不上传到 GitHub；页面刷新不会自动恢复未保存工程。PDF worker、字体及解码资源随网站本地托管。Markdown 中主动引用的 HTTP 图片会请求该图片地址，点击外链会打开外部网站。

## 本地运行

```bash
npm install
npm run dev
```

使用 Node.js 22.18+。生产静态文件输出到 `out/`：

```bash
npm test
npm run build
```

通过本地预览服务打开已有工作区时，先运行 `npm run build`，再指定授权文件夹。

```bash
npm run serve:local -- --workspace "/path/to/workspace"
```

打开终端输出的 `http://127.0.0.1:4173/?localWorkspace=1`。服务只监听本机，点击“保存”会写入变更的文件。文件夹也可通过 `ZHIJIAN_WORKSPACE_DIR` 指定，端口可通过 `--port` 或 `PORT` 指定。浏览普通首页会打开空白工作区。

GitHub Actions 在 `main` 更新后运行存储测试、构建并部署 GitHub Pages。构建会复制 PDF.js worker、字体、CMap 和 WASM 到静态资源目录；这些生成文件不提交到仓库。

浏览器回归测试使用合成 Markdown、两页 PDF 和图片，不读取个人文件：

```bash
npm install --no-save playwright
npx playwright install chromium
GITHUB_ACTIONS=true npm run build
SMOKE_ARTIFACT_DIR=./test-results npm run test:browser
```

测试覆盖导入、编辑、PDF 页码跳转、关系与颜色、拖动、导出后重开、错误状态，以及宽屏／窄屏／200% 文字。可用 `PLAYWRIGHT_CHANNEL=chrome` 指定本机 Chrome。

## macOS 桌面版

桌面版把同一工作区及 PDF 阅读资源封装进 Electron，打开应用即可使用，不依赖 GitHub Pages 在线服务。工程仍使用普通的 `workspace.json + Markdown + PDF + 图片` 文件，可与网页版互换；默认不附带个人草稿。通过系统选择器打开或保存工程文件夹，也保留 ZIP 导入／导出。

在 macOS 上安装依赖后，本地运行桌面窗口：

```bash
npm install
npm run desktop
```

构建 Apple Silicon（M 系列芯片，arm64）安装包：

```bash
npm run dist:mac
```

构建先以 `DESKTOP_BUILD=1` 导出不含 GitHub Pages 路径前缀的静态网站，再生成 macOS 图标和安装包。签名与打包在系统临时目录中进行，避免同步目录的文件元数据干扰签名。通过应用签名、DMG、ZIP 和复制校验后，安装包写入 `release/`：

- `Zhijian-<版本>-mac-arm64.dmg`：打开后将 `Zhijian.app` 拖入“应用程序”
- `Zhijian-<版本>-mac-arm64.zip`：解压得到 `Zhijian.app`

`Zhijian.app` 的显示名称为“枝间”。打包日志和未压缩应用保留在本次系统临时目录；构建结束会输出实际路径及可直接运行的窗口测试命令。临时目录不作为长期安装位置，请通过 DMG 或 ZIP 安装应用。

默认配置只构建 arm64；不提供已验证的 Intel 版本。打包只包含桌面启动代码、静态网站及 Electron 运行时，Next.js 等开发依赖不作为应用运行时打包。PDF worker、字体、CMap 和解码器包含在应用中；Markdown 主动引用的远程图片和外链仍需要网络。

当前 Demo 使用本地 ad-hoc 签名，没有 Apple Developer ID 签名或 Apple 公证，不通过 App Store 分发。其他 Mac 的 Gatekeeper 可能拦截；应确认来源后按 macOS 的安全提示处理。正式对外分发前需配置自己的 Developer ID 并完成公证；构建不会自动发布安装包，也不会读取签名账号凭据。

安装包和生成图标不提交到 Git；图标源文件为 `desktop/icon.svg`，沿用网页的绿色连线方块标识。运行 `node scripts/prepare-desktop-icon.mjs` 可单独生成图标；脚本会验证 PNG 尺寸和 ICNS 文件头，失败时退出而不使用替代图标。

桌面文件读写测试与窗口回归测试：

```bash
npm run test:desktop-files
npm install --no-save playwright
npm run desktop:build
npm run test:desktop
```

窗口测试会启动真实 Electron 窗口，用临时目录中的合成文档验证文件读写、PDF、原生菜单及未保存关闭保护，并输出截图。已打包应用也可用同一测试验证；将下面路径替换为打包结束输出的实际应用路径：

```bash
PACKAGED_APP_EXECUTABLE="/实际临时构建目录/output/mac-arm64/Zhijian.app/Contents/MacOS/Zhijian" npm run test:desktop
```
