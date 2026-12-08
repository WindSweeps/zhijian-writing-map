/**
 * macOS-specific regression for the actual Electron application, including a packaged .app.
 * The existing browser-smoke covers webpage ZIP and responsive behavior but cannot test
 * native directory authority, Electron isolation, menus, or unsaved-window protection.
 * Run after the desktop static build; set PACKAGED_APP_EXECUTABLE to test a built binary.
 * PLAYWRIGHT_MODULE can point to an externally installed Playwright module. A zero exit
 * means synthetic Markdown/PDF/image files round-tripped and runtime assertions passed;
 * inspect the listed temporary screenshots as the final visual check.
 */
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, access } from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { unzipSync, strFromU8 } from "fflate";

const { _electron: electron } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const require = createRequire(import.meta.url);
const repository = resolve(fileURLToPath(new URL("..", import.meta.url)));
const executablePath = process.env.PACKAGED_APP_EXECUTABLE || require("electron");
const artifacts = resolve(process.env.SMOKE_ARTIFACT_DIR || join(repository, "test-results"));
await mkdir(artifacts, { recursive: true });
const temporary = await mkdtemp(join(artifacts, "zhijian-desktop-smoke-"));
const source = join(temporary, "Synthetic project");
const destination = join(temporary, "Saved copy");
await mkdir(source);
await mkdir(destination);
const report = { executablePath, temporary, passed: [], screenshots: [], layouts: [], consoleErrors: [], pageErrors: [], failedRequests: [], remoteRequests: [], crashes: [] };

// Tiny, generated, two-page fixture with deterministic bytes; no personal documents.
function makePDF() {
  const content = ["FIRST", "SECOND"].map(label => `BT /F1 24 Tf 35 240 Td (SYNTHETIC ${label} PAGE) Tj ET`);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>",
    ...content.map((_, i) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 300] /Resources << /Font << /F1 5 0 R >> >> /Contents ${6 + i} 0 R >>`),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...content.map(text => `<< /Length ${text.length} >>\nstream\n${text}\nendstream`),
  ];
  let text = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((body, i) => { offsets.push(Buffer.byteLength(text)); text += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = Buffer.byteLength(text);
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text);
}
const node = (id, kind, path, x, y) => ({ id, kind, path, title: id, parentId: null, color: null, position: { x, y }, page: 1, note: "" });
const project = { format: "zhijian", version: 2, title: "Synthetic desktop project", nodes: [node("Desktop note", "markdown", "notes/note.md", 50, 60), node("PDF reference", "pdf", "sources/reference.pdf", 370, 220)], links: [], view: { mode: "map", zoom: 1 }, sideNote: "", resources: ["assets/test.png"] };
const markdown = "# Native desktop note\r\n\r\nRead [reference page two](../sources/reference.pdf#page=2).\r\n\r\n![Synthetic image](../assets/test.png)\r\n";
const revised = `${markdown}\n## Edited in the Mac app\n\n中文正文与 multiple lines.\nNext line survives native save.\n`;
const noteAnnotation = { quote: "中文正文", body: "检查正文顺序。", collapsed: true };
const pdfAnnotation = { quote: "SYNTHETIC SECOND PAGE", body: "核对第二页。", page: 2, collapsed: true };
const pdf = makePDF();
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZV8AAAAASUVORK5CYII=", "base64");
const inputFiles = { "workspace.json": JSON.stringify(project, null, 2), "notes/note.md": markdown, "sources/reference.pdf": pdf, "assets/test.png": png, "unrelated.txt": "Unrelated existing file must survive." };
for (const [path, contents] of Object.entries(inputFiles)) { await mkdir(dirname(join(source, path)), { recursive: true }); await writeFile(join(source, path), contents); }

let application;
let page;
async function check(name, run) { await run(); report.passed.push(name); console.log(`PASS ${name}`); }
async function screenshot(name) { const path = join(temporary, `${name}.png`); await page.screenshot({ path, fullPage: true }); report.screenshots.push(path); }
async function chooseFolder(path) { await application.evaluate((_, path) => { globalThis.__desktopSmoke.dialogPaths.push(path); }, path); }
async function triggerMenu(accelerator) {
  return application.evaluate(({ Menu, BrowserWindow }, accelerator) => {
    function find(items) { for (const item of items) { if (item.accelerator === accelerator) return item; const nested = item.submenu && find(item.submenu.items); if (nested) return nested; } }
    const item = find(Menu.getApplicationMenu().items);
    if (!item) throw new Error(`No native menu for ${accelerator}`);
    item.click(item, BrowserWindow.getAllWindows()[0], {});
    return { label: item.label, accelerator: item.accelerator };
  }, accelerator);
}
async function waitSaved(folderName) {
  await page.waitForFunction(folderName => document.querySelector(".save-status")?.textContent === "已保存" && document.querySelector(".message-bar")?.textContent.includes("已保存到文件夹") && (!folderName || document.querySelector(".workspace-location")?.textContent === folderName), folderName);
  assert.equal(await page.locator(".message-bar[role=alert]").count(), 0, "native save unexpectedly showed an error");
}
async function pdfReady(number) {
  await page.locator(`canvas[aria-label="PDF 第 ${number} 页，共 2 页"]`).waitFor({ state: "visible", timeout: 20000 });
  await page.waitForFunction(() => document.querySelector(".pdf-canvas-stage")?.getAttribute("aria-busy") === "false" && document.querySelector("canvas")?.width > 0);
}
async function selectFile(title) { await page.locator(".file-row").filter({ has: page.locator("strong", { hasText: title }) }).click(); }
const annotationDrawer = () => page.locator(".annotations-drawer");
async function createFoldedAnnotation({ quote, body, page: targetPage }) {
  const drawer = annotationDrawer();
  await drawer.getByRole("button", { name: "新建批注", exact: true }).click();
  const form = drawer.getByRole("form", { name: "新建批注表单" });
  if (targetPage) {
    assert.equal(await form.getByLabel("PDF 页码").inputValue(), String(targetPage));
    await form.getByLabel("摘录").fill(quote);
  } else assert.equal(await form.getByLabel("摘录").inputValue(), quote);
  await form.getByLabel("批注正文").fill(body);
  await form.getByRole("button", { name: "添加批注", exact: true }).click();
  const card = drawer.locator(".annotation-list .annotation-card");
  assert.equal(await card.getByLabel("批注正文").inputValue(), body);
  await card.getByRole("button", { name: "折叠第 1 条批注", exact: true }).click();
  await card.getByLabel("批注正文").waitFor({ state: "hidden" });
}
async function verifyFoldedAnnotation({ quote, body, page: targetPage }) {
  const drawer = annotationDrawer();
  await drawer.getByRole("button", { name: "展开批注抽屉", exact: true }).click();
  const card = drawer.locator(".annotation-list .annotation-card");
  if (targetPage) await card.getByRole("button", { name: `跳转到 PDF 第 ${targetPage} 页` }).waitFor();
  await card.getByRole("button", { name: "展开第 1 条批注", exact: true }).click();
  assert.equal(await card.getByLabel("批注正文").inputValue(), body);
  assert.equal(await card.getByLabel("摘录").inputValue(), quote);
  if (targetPage) assert.equal(await card.getByLabel("PDF 页码").inputValue(), String(targetPage));
  await card.getByRole("button", { name: "折叠第 1 条批注", exact: true }).click();
}
function observeWindow(window) {
  window.on("console", msg => { if (msg.type() === "error") report.consoleErrors.push(msg.text()); });
  window.on("pageerror", error => report.pageErrors.push(error.message));
  window.on("crash", () => report.crashes.push("renderer crash"));
  window.on("requestfailed", request => { if (request.failure()?.errorText !== "net::ERR_ABORTED") report.failedRequests.push({ url: request.url(), error: request.failure()?.errorText }); });
  window.on("request", request => { if (/^https?:/.test(request.url())) report.remoteRequests.push(request.url()); });
  // Electron handles beforeunload through its native will-prevent-unload listener;
  // responding through CDP races that native decision and can close the wrong dialog.
  window.on("dialog", dialog => { if (dialog.type() !== "beforeunload") void dialog.accept().catch(() => {}); });
}
async function layout(width, enlarged = false) {
  await application.evaluate(({ BrowserWindow }, size) => { BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height); }, { width, height: 900 });
  await page.evaluate(enlarged => { document.documentElement.style.fontSize = enlarged ? "32px" : ""; }, enlarged);
  await page.waitForTimeout(150);
  const state = await page.evaluate(() => {
    const visible = el => !!el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
    const controls = [...document.querySelectorAll(".app-header button,.workspace-bar button,.mobile-tabs button")].filter(visible).map(el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, bottom: r.bottom }; });
    return { width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth, controls, fontSize: getComputedStyle(document.documentElement).fontSize };
  });
  assert.ok(Math.abs(state.width - width) <= 2, `Native content width was ${state.width}, expected ${width}`);
  assert.ok(state.scrollWidth <= state.width + 1, "Unexpected horizontal window overflow");
  assert.ok(state.controls.every(control => control.left >= -1 && control.right <= state.width + 1 && control.bottom <= state.height + 1), "Native window controls exceed viewport");
  report.layouts.push({ width: state.width, height: state.height, scrollWidth: state.scrollWidth, fontSize: state.fontSize });
  await screenshot(`desktop-${width}${enlarged ? "-text200" : ""}`);
}
async function assertSaved(folder, expectedText = revised) {
  assert.equal(await readFile(join(folder, "notes/note.md"), "utf8"), expectedText);
  assert.deepEqual(await readFile(join(folder, "sources/reference.pdf")), pdf);
  assert.deepEqual(await readFile(join(folder, "assets/test.png")), png);
  const saved = JSON.parse(await readFile(join(folder, "workspace.json"), "utf8"));
  assert.equal(saved.format, "zhijian"); assert.equal(saved.version, 2); assert.equal(saved.nodes.length, 2);
  return saved;
}

try {
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name, value]) => name !== "ELECTRON_RUN_AS_NODE" && value !== undefined));
  const args = [...(process.env.PACKAGED_APP_EXECUTABLE ? [] : [repository]), `--user-data-dir=${join(temporary, "profile")}`];
  application = await electron.launch({ executablePath, args, cwd: repository, env: environment, timeout: 30000 });
  await application.evaluate(({ dialog, app }) => {
    globalThis.__desktopSmoke = { dialogPaths: [], dialogs: [], exportPaths: [], exports: [], closeResponses: [], closeDialogs: [], menu: [], errors: [] };
    dialog.showOpenDialog = async (...args) => {
      const options = args.at(-1); globalThis.__desktopSmoke.dialogs.push(options);
      const path = globalThis.__desktopSmoke.dialogPaths.shift();
      return path ? { canceled: false, filePaths: [path] } : { canceled: true, filePaths: [] };
    };
    dialog.showSaveDialog = async (...args) => { globalThis.__desktopSmoke.exports.push(args.at(-1)); const filePath = globalThis.__desktopSmoke.exportPaths.shift(); return filePath ? { canceled: false, filePath } : { canceled: true }; };
    dialog.showMessageBoxSync = (...args) => { globalThis.__desktopSmoke.closeDialogs.push(args.at(-1)); return globalThis.__desktopSmoke.closeResponses.shift() ?? 0; };
    app.on("render-process-gone", (_, __, details) => { globalThis.__desktopSmoke.errors.push(details); });
  });
  page = await application.firstWindow();
  observeWindow(page);
  await page.getByRole("button", { name: "新建空白笔记", exact: true }).waitFor({ timeout: 20000 });
  await check("real application opens offline with a blank functional workspace", async () => {
    assert.match(page.url(), /^app:\/\/workspace\//);
    assert.equal(await page.locator(".map-node").count(), 0);
    assert.doesNotMatch(await page.locator("body").innerText(), /夕阳|学姐|学妹|存在主义|Teenie|第一章/i);
    await page.context().setOffline(true);
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("button", { name: "新建空白笔记", exact: true }).waitFor();
  });
  await check("offline desktop appearance and divider widths persist in the test profile", async () => {
    const theme = page.getByRole("button", { name: "切换深浅外观" });
    const separator = page.getByRole("separator", { name: "调整阅读栏宽度" });
    const original = Number(await separator.getAttribute("aria-valuenow"));
    await theme.click();
    await separator.press("ArrowLeft");
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await theme.getAttribute("aria-pressed"), "true");
    assert.equal(Number(await separator.getAttribute("aria-valuenow")), original + 16);
    await screenshot("desktop-dark-empty");
    await separator.press("Enter");
    await theme.click();
  });
  await check("renderer sandbox and context isolation remain enabled", async () => {
    const preferences = await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences());
    assert.equal(preferences.contextIsolation, true); assert.equal(preferences.sandbox, true); assert.equal(preferences.nodeIntegration, false); assert.notEqual(preferences.webSecurity, false);
    const globals = await page.evaluate(() => ({ require: typeof window.require, process: typeof window.process, bridge: Object.keys(window.zhijianDesktop).sort(), platform: window.zhijianDesktop.platform }));
    assert.equal(globals.require, "undefined"); assert.equal(globals.process, "undefined"); assert.equal(globals.platform, "darwin");
    assert.deepEqual(globals.bridge, ["chooseSaveFolder", "exportArchive", "onCommand", "openFolder", "platform", "saveFolder"].sort());
  });
  await check("native folder picker loads Markdown, PDF and image", async () => {
    await chooseFolder(source);
    await page.getByRole("button", { name: "打开文件夹", exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll(".map-node").length === 2);
    assert.equal(await page.getByLabel("工程名称").inputValue(), project.title);
    // Textareas normalize CRLF in the DOM, while the model preserves untouched bytes.
    assert.equal(await page.getByLabel("Markdown 正文").inputValue(), markdown.replaceAll("\r\n", "\n"));
    assert.match(await page.locator(".workspace-location").innerText(), /Synthetic project/);
    await page.getByRole("button", { name: "保存", exact: true }).click(); await waitSaved();
    await assertSaved(source, markdown);
  });
  let normalizedRevised;
  await check("native editor previews local image and follows a PDF page citation offline", async () => {
    await page.getByLabel("Markdown 正文").fill(revised);
    normalizedRevised = await page.getByLabel("Markdown 正文").inputValue();
    await page.getByRole("button", { name: "预览", exact: true }).click();
    await page.waitForFunction(() => document.querySelector(".markdown-image")?.naturalWidth === 1);
    await page.getByRole("link", { name: "reference page two", exact: true }).click(); await pdfReady(2);
    await screenshot("desktop-pdf-page2");
    await page.getByRole("button", { name: "上一页", exact: true }).click(); await pdfReady(1);
    await page.getByRole("button", { name: "下一页", exact: true }).click(); await pdfReady(2);
  });
  await check("native Markdown and PDF annotations create and fold offline", async () => {
    await createFoldedAnnotation(pdfAnnotation);
    await selectFile("Desktop note");
    await page.getByRole("button", { name: "源码", exact: true }).click();
    await page.getByLabel("Markdown 正文").evaluate((editor, quote) => {
      editor.focus();
      const start = editor.value.indexOf(quote);
      editor.setSelectionRange(start, start + quote.length);
    }, noteAnnotation.quote);
    await createFoldedAnnotation(noteAnnotation);
    assert.equal(await page.locator(".save-status").innerText(), "未保存");
    await screenshot("desktop-markdown-annotation-folded");
  });
  await check("native Save menu writes the connected directory and preserves unrelated files", async () => {
    await triggerMenu("CmdOrCtrl+S"); await waitSaved();
    const saved = await assertSaved(source, normalizedRevised); assert.equal(saved.nodes[1].page, 2);
    assert.deepEqual(saved.nodes.map(node => node.annotations.map(({ id, createdAt, ...annotation }) => {
      assert.ok(id);
      assert.equal(new Date(createdAt).toISOString(), createdAt);
      return annotation;
    })), [[noteAnnotation], [pdfAnnotation]]);
    assert.equal(await readFile(join(source, "unrelated.txt"), "utf8"), inputFiles["unrelated.txt"]);
  });
  await check("native Save As copies a portable project and native Open restores it", async () => {
    await chooseFolder(destination); await triggerMenu("CmdOrCtrl+Shift+S"); await waitSaved("Saved copy");
    await assertSaved(destination, normalizedRevised);
    await triggerMenu("CmdOrCtrl+N"); await page.waitForFunction(() => document.querySelectorAll(".map-node").length === 0);
    await chooseFolder(destination); await triggerMenu("CmdOrCtrl+O");
    await page.waitForFunction(() => document.querySelectorAll(".map-node").length === 2);
    await page.getByRole("button", { name: "源码", exact: true }).click();
    assert.equal(await page.getByLabel("Markdown 正文").inputValue(), normalizedRevised);
    await selectFile("PDF reference"); await pdfReady(2);
  });
  await check("native folder reopen restores both annotations and their collapsed state", async () => {
    await verifyFoldedAnnotation(pdfAnnotation);
    await screenshot("desktop-pdf-annotation-restored");
    await selectFile("Desktop note");
    await verifyFoldedAnnotation(noteAnnotation);
    await triggerMenu("CmdOrCtrl+S"); await waitSaved("Saved copy");
  });
  await check("bridge rejects unauthorized tokens and traversal without filesystem writes", async () => {
    const invalidToken = await page.evaluate(async () => { try { await window.zhijianDesktop.saveFolder("not-a-granted-token", [{ path: "outside.md", data: new Uint8Array([1]) }]); return "allowed"; } catch (error) { return error.message; } });
    assert.notEqual(invalidToken, "allowed");
    await chooseFolder(source);
    const invalidPath = await page.evaluate(async () => { const folder = await window.zhijianDesktop.openFolder(); try { await window.zhijianDesktop.saveFolder(folder.token, [{ path: "../outside.md", data: new Uint8Array([1]) }]); return "allowed"; } catch (error) { return error.message; } });
    assert.notEqual(invalidPath, "allowed");
    await assert.rejects(access(join(temporary, "outside.md")));
    await assertSaved(source, normalizedRevised);
  });
  await check("native windows remain usable at wide, medium, minimum and enlarged text sizes", async () => {
    for (const width of [1440, 1024, 961, 960, 740]) await layout(width);
    await layout(1440, true);
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
  });
  await check("closing a dirty native window asks before losing edits and Cancel preserves it", async () => {
    await selectFile("Desktop note"); await page.getByRole("button", { name: "源码", exact: true }).click();
    await page.getByLabel("Markdown 正文").fill(`${normalizedRevised}\nUnsaved closing check.\n`);
    await page.waitForFunction(() => document.querySelector(".save-status")?.textContent === "未保存");
    await application.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
    await application.evaluate(async () => { for (let attempt = 0; attempt < 50 && !globalThis.__desktopSmoke.closeDialogs.length; attempt++) await new Promise(resolve => setTimeout(resolve, 50)); });
    const close = await application.evaluate(({ BrowserWindow }) => ({ dialogs: globalThis.__desktopSmoke.closeDialogs, windows: BrowserWindow.getAllWindows().length }));
    assert.equal(close.windows, 1); assert.ok(close.dialogs.length > 0, "Native unsaved confirmation was not shown");
    assert.match(await page.getByLabel("Markdown 正文").inputValue(), /Unsaved closing check/);
    await page.getByRole("button", { name: "保存", exact: true }).click(); await waitSaved();
  });
  await check("native ZIP export cancellation preserves dirty state and successful export writes actual bytes", async () => {
    await triggerMenu("CmdOrCtrl+N"); await page.getByRole("button", { name: "新建空白笔记", exact: true }).click();
    const body = "# Exported on Mac\n\nSynthetic content only.\n";
    await page.getByLabel("Markdown 正文").fill(body);
    await triggerMenu("CmdOrCtrl+Shift+E");
    await page.waitForFunction(() => document.querySelector(".save-status")?.textContent === "未保存");
    await application.evaluate(async () => { for (let attempt = 0; attempt < 50 && !globalThis.__desktopSmoke.exports.length; attempt++) await new Promise(resolve => setTimeout(resolve, 50)); });
    assert.equal(await page.locator(".save-status").innerText(), "未保存");
    const archive = join(temporary, "Native export.zip");
    await application.evaluate((_, path) => { globalThis.__desktopSmoke.exportPaths.push(path); }, archive);
    await triggerMenu("CmdOrCtrl+Shift+E");
    await page.waitForFunction(() => document.querySelector(".save-status")?.textContent === "本地工程");
    const entries = unzipSync(await readFile(archive));
    const saved = JSON.parse(strFromU8(entries["workspace.json"]));
    assert.equal(saved.nodes.length, 1); assert.equal(strFromU8(entries[saved.nodes[0].path]), body);
  });
  await check("File Open re-creates a closed Mac window and opens the selected project", async () => {
    const closed = page.waitForEvent("close");
    await application.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
    await closed;
    assert.equal(await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 0);
    await chooseFolder(source);
    const nextWindow = application.waitForEvent("window");
    await triggerMenu("CmdOrCtrl+O");
    page = await nextWindow; observeWindow(page);
    await page.waitForFunction(() => document.querySelectorAll(".map-node").length === 2);
    assert.equal(await page.getByLabel("工程名称").inputValue(), project.title);
  });
  const errors = await application.evaluate(() => globalThis.__desktopSmoke.errors);
  assert.deepEqual(errors, []); assert.deepEqual(report.pageErrors, []); assert.deepEqual(report.consoleErrors, []); assert.deepEqual(report.crashes, []); assert.deepEqual(report.failedRequests, []); assert.deepEqual(report.remoteRequests, []);
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  report.failure = error.stack;
  if (page && !page.isClosed()) await screenshot("desktop-failure").catch(() => {});
  console.error(JSON.stringify(report, null, 2)); process.exitCode = 1;
} finally {
  // Never dismiss a real user's prompt: this app instance contains only the generated fixture.
  if (application) { await application.evaluate(() => { globalThis.__desktopSmoke.closeResponses.push(1); }).catch(() => {}); await application.close().catch(() => {}); }
}
