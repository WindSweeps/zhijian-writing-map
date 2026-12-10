/**
 * Repository-specific browser regression: actual static Pages export, no private files.
 * Existing workspace unit tests cover serialization but cannot exercise canvas rendering,
 * browser ZIP downloads, keyboard/pointer controls, or responsive panel visibility.
 * Run after GITHUB_ACTIONS=true npm run build with PLAYWRIGHT_MODULE set to the
 * installed Playwright module if it is not available through ordinary Node resolution.
 * A successful exit and JSON report mean synthetic data round-tripped byte-for-byte;
 * screenshots in the temporary directory still require human visual inspection.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, stat } from "node:fs/promises";
import { resolve, extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import sharp from "sharp";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const root = resolve(fileURLToPath(new URL("../out", import.meta.url)));
const base = "/zhijian-writing-map";
const artifacts = resolve(process.env.SMOKE_ARTIFACT_DIR || "test-results");
await mkdir(artifacts, { recursive: true });
const report = { passed: [], screenshots: [], layouts: [], typography: [], contrast: [], consoleErrors: [], pageErrors: [], failedRequests: [] };
const mime = { ".html": "text/html", ".js": "application/javascript", ".mjs": "application/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".wasm": "application/wasm", ".ttf": "font/ttf", ".woff2": "font/woff2" };
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
    if (!(url.pathname === base || url.pathname.startsWith(`${base}/`))) { res.writeHead(404); res.end(); return; }
    let target = resolve(root, `.${decodeURIComponent(url.pathname.slice(base.length) || "/")}`);
    if (target !== root && !target.startsWith(root + sep)) { res.writeHead(403); res.end(); return; }
    if ((await stat(target)).isDirectory()) target = join(target, "index.html");
    res.writeHead(200, { "Content-Type": mime[extname(target)] || "application/octet-stream", "Cache-Control": "no-store" });
    res.end(await readFile(target));
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}${base}/`;

function makePDF(count = 2) {
  const pages = Array.from({ length: count }, (_, i) => `BT /F1 24 Tf 35 240 Td (SYNTHETIC REFERENCE PAGE ${i === 0 ? "ONE" : "TWO"}) Tj ET`);
  const fontId = count + 3;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${count} /Kids [${pages.map((_, i) => `${i + 3} 0 R`).join(" ")}] >>`,
    ...pages.map((_, i) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 300] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${fontId + i + 1} 0 R >>`),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...pages.map(content => `<< /Length ${content.length} >>\nstream\n${content}\nendstream`),
  ];
  let text = "%PDF-1.4\n";
  const offsets = [0];
  for (const [index, body] of objects.entries()) { offsets.push(Buffer.byteLength(text)); text += `${index + 1} 0 obj\n${body}\nendobj\n`; }
  const xref = Buffer.byteLength(text);
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  text += offsets.slice(1).map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text);
}
const node = (id, kind, path, x, y) => ({ id, kind, path, title: id, parentId: null, color: null, position: { x, y }, page: 1, note: "" });
const project = { format: "zhijian", version: 2, title: "Synthetic writing project", nodes: [node("Research note", "markdown", "notes/note.md", 40, 50), node("Reference PDF", "pdf", "sources/reference.pdf", 350, 210), node("Related note", "markdown", "notes/related.md", 40, 350)], links: [], view: { mode: "map", zoom: 1 }, sideNote: "" };
const markdown = "# Synthetic research\n\nRead the [second reference page](../sources/reference.pdf#page=2).\n\n![Test image](../assets/test.png)\n\n- First observation\n- Second observation\n";
const revised = `${markdown}\n## Added in browser\n\nMultiple lines survive editing.\nA second line with 中文正文。\n\n| Item | Value |\n| --- | --- |\n| A | B |\n`;
const pdf = makePDF();
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZV8AAAAASUVORK5CYII=", "base64");
const files = { "workspace.json": strToU8(JSON.stringify(project)), "notes/note.md": strToU8(markdown), "notes/related.md": strToU8("# Related material\n\nIndependent note.\n"), "sources/reference.pdf": pdf, "assets/test.png": png };
const inputArchive = Buffer.from(zipSync(files));
let browser;
let page;
async function check(name, run) { await run(); report.passed.push(name); console.log(`PASS ${name}`); }
async function shot(name) { const path = join(artifacts, `zhijian-demo-${name}.png`); await page.screenshot({ path, fullPage: true, animations: "disabled" }); report.screenshots.push(path); }
async function upload(buffer, name = "synthetic-workspace.zip") { await page.getByLabel("打开工程 ZIP", { exact: true }).setInputFiles({ name, mimeType: "application/zip", buffer }); }
async function fileSelect(title) { await page.locator(".file-row").filter({ has: page.locator("strong", { hasText: title }) }).click(); }
async function relations() { await page.locator(".reader-tabs").getByRole("button", { name: /^关联/ }).click(); }
async function pdfReady(pageNumber) {
  await page.locator(`canvas[aria-label="PDF 第 ${pageNumber} 页，共 2 页"]`).waitFor({ state: "visible", timeout: 20000 });
  await page.waitForFunction(() => document.querySelector(".pdf-canvas-stage")?.getAttribute("aria-busy") === "false" && document.querySelector("canvas")?.width > 0);
}
const drawer = () => page.locator(".annotations-drawer");
const drawerToggle = () => drawer().locator(".annotations-toggle");
const annotationCards = () => drawer().locator(".annotation-list .annotation-card");
async function settleAnimations(locator) {
  await locator.evaluate(element => new Promise(resolve => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}))).then(resolve);
      });
    });
  }));
}
async function addAnnotation(body, { quote, pdfPage } = {}) {
  await drawer().getByRole("button", { name: "新建批注", exact: true }).click();
  const draft = drawer().getByRole("form", { name: "新建批注表单" });
  const bodyInput = draft.getByLabel("批注正文");
  await page.waitForFunction(() => document.activeElement?.matches(".annotation-draft textarea[name=body]"));
  if (quote !== undefined) assert.equal(await draft.getByLabel("摘录").inputValue(), quote);
  if (pdfPage !== undefined) assert.equal(await draft.getByLabel("PDF 页码").inputValue(), String(pdfPage));
  await bodyInput.fill(body);
  await draft.getByRole("button", { name: "添加批注", exact: true }).click();
  await draft.waitFor({ state: "hidden" });
  assert.equal(await annotationCards().first().getByLabel("批注正文").inputValue(), body);
}
async function typography(name, enlarged) {
  const samples = await page.evaluate(() => {
    const visible = element => element.checkVisibility({ visibilityProperty: true });
    const inspect = (element, text, pseudo) => ({ text: text.trim().slice(0, 40), px: parseFloat(getComputedStyle(element, pseudo).fontSize) });
    const samples = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = walker.currentNode;
      if (text.textContent.trim() && visible(text.parentElement)) samples.push(inspect(text.parentElement, text.textContent));
    }
    for (const input of document.querySelectorAll("input, textarea, select")) {
      if (!visible(input)) continue;
      samples.push(inspect(input, input.value || input.getAttribute("aria-label") || ""));
      if (input.placeholder) samples.push(inspect(input, input.placeholder, "::placeholder"));
    }
    return samples;
  });
  const scale = enlarged ? 2 : 1;
  const violations = samples.filter(({ px }) => Math.round(px) % 6 !== 0 || ![12, 18, 24, 30].includes(px / scale));
  assert.deepEqual(violations, [], `${name}: calculated text sizes`);
  assert.ok(samples.length > 0);
  report.typography.push({ name, count: samples.length, sizes: [...new Set(samples.map(sample => sample.px))].sort((a, b) => a - b) });
}

function contrastRatio(foreground, background) {
  const luminance = rgb => {
    const [red, green, blue] = rgb.map(value => value / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
    return .2126 * red + .7152 * green + .0722 * blue;
  };
  const [dark, light] = [foreground, background].map(luminance).sort((a, b) => a - b);
  return (light + .05) / (dark + .05);
}

async function contrast(name) {
  const palette = await page.locator(".app-shell").evaluate(shell => {
    const colors = getComputedStyle(shell);
    const pairs = [
      ["--ink", "--paper"], ["--muted", "--paper"], ["--accent", "--paper"], ["--muted", "--panel"],
      ["--ink", "--canvas"], ["--accent-strong", "--glass-selected"], ["--warning", "--glass-selected"],
      ["--file-ink", "--file-bg"], ["--pdf-ink", "--pdf-bg"], ["--ink", "--code"],
      ["--accent-strong", "--accent-light"], ["--error", "--error-bg"], ["#ffffff", "--primary-end"],
    ];
    const resolveColor = color => color.startsWith("--") ? colors.getPropertyValue(color) : color;
    return pairs.map(pair => ({ pair, rgb: pair.map(color => resolveColor(color).trim().slice(1).match(/../g).map(value => parseInt(value, 16))) }));
  });
  const pairs = palette.map(({ pair, rgb }) => ({ pair, ratio: contrastRatio(...rgb) }));
  assert.deepEqual(pairs.filter(({ ratio }) => !(ratio >= 4.5)), [], `${name}: palette contrast`);

  const surfaces = [".project-title", ".workspace-location", ".workspace-empty > p", ".workspace-empty dd"];
  const points = await page.locator(surfaces.join(",")).evaluateAll(elements => elements.flatMap(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const rects = range.getClientRects();
    const box = rects.length ? rects[0] : element.getBoundingClientRect();
    const rgb = getComputedStyle(element).color.match(/\d+/g).map(Number);
    return [.15, .5, .85].map(fraction => ({ x: Math.floor(box.x + box.width * fraction), y: Math.floor(box.y + box.height / 2), rgb }));
  }));
  const backdrop = await page.screenshot({ scale: "css", style: `${surfaces.flatMap(selector => [selector, `${selector} *`]).join(",")} { color: transparent !important; }` });
  const { data, info } = await sharp(backdrop).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const rendered = points.map(({ x, y, rgb }) => {
    const offset = (y * info.width + x) * info.channels;
    return contrastRatio(rgb, [...data.subarray(offset, offset + 3)]);
  });
  assert.ok(Math.min(...rendered) >= 4.5, `${name}: contrast on rendered glass was ${Math.min(...rendered)}`);
  report.contrast.push({ name, palettePairs: pairs.length, paletteMinimum: Math.min(...pairs.map(({ ratio }) => ratio)), renderedSamples: rendered.length, renderedMinimum: Math.min(...rendered) });
}

async function layout(width, name, enlarged = false) {
  await page.setViewportSize({ width, height: 900 });
  await page.evaluate(enlarged => { document.documentElement.style.fontSize = enlarged ? "32px" : ""; }, enlarged);
  await page.waitForTimeout(100);
  const result = await page.evaluate(() => {
    const root = document.documentElement;
    const visible = element => !!(element.getClientRects().length && getComputedStyle(element).visibility !== "hidden");
    const controls = [...document.querySelectorAll(".app-header button,.workspace-bar button,.mobile-tabs button,.map-footer button,.reader-tabs button,.pdf-toolbar :is(button,input,a)")].filter(visible).map(e => { const r = e.getBoundingClientRect(); return { text: e.textContent.trim(), x: r.x, right: r.right, y: r.y, bottom: r.bottom }; });
    const panels = [...document.querySelectorAll(".workspace-grid > *")].filter(visible).map(e => ({ class: e.className, width: e.getBoundingClientRect().width, height: e.getBoundingClientRect().height }));
    return { width: innerWidth, scrollWidth: root.scrollWidth, height: innerHeight, controls, panels };
  });
  report.layouts.push({ name, enlarged, width: result.width, scrollWidth: result.scrollWidth, panels: result.panels });
  assert.ok(result.scrollWidth <= width + 1, `${name}: horizontal page overflow ${result.scrollWidth}/${width}`);
  assert.ok(result.controls.every(control => control.x >= -1 && control.right <= width + 1 && control.bottom <= 901), `${name}: controls outside viewport`);
  assert.ok(result.panels.every(panel => panel.height > 150), `${name}: content panel collapsed`);
  await typography(name, enlarged);
  await shot(name);
}

async function annotationLayout(name, expanded, enlarged, minimumPageHeight) {
  const geometry = await drawer().evaluate((element, expanded) => {
    const drawer = element.getBoundingClientRect();
    const pane = element.closest(".document-panel").getBoundingClientRect();
    const content = element.previousElementSibling.getBoundingClientRect();
    const stage = element.parentElement.querySelector(".pdf-canvas-stage")?.getBoundingClientRect();
    const scroll = element.querySelector(".annotations-scroll");
    const controls = [...element.querySelectorAll("button, textarea, input")].filter(control => control.checkVisibility()).map(control => {
      const { left, right, top, bottom } = control.getBoundingClientRect();
      return { label: control.textContent.trim() || control.getAttribute("aria-label"), left, right, top, bottom };
    });
    return {
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth || drawer.left < pane.left || drawer.right > pane.right || (expanded && scroll.scrollWidth > scroll.clientWidth + 1),
      documentHeight: content.height,
      pdfVisibleHeight: stage ? Math.min(content.bottom, stage.bottom) - Math.max(content.top, stage.top) : null,
      drawerHeight: drawer.height,
      scrollHeight: scroll.clientHeight,
      footerBottom: element.nextElementSibling.getBoundingClientRect().bottom,
      viewportHeight: innerHeight,
      headingHeight: element.firstElementChild.getBoundingClientRect().height,
      outside: controls.filter(control => control.left < drawer.left || control.right > drawer.right || control.top < drawer.top && !expanded || control.bottom > drawer.bottom && !expanded),
    };
  }, expanded);
  assert.equal(geometry.horizontalOverflow, false, name);
  assert.deepEqual(geometry.outside, [], `${name}: annotation controls outside drawer`);
  assert.ok(geometry.documentHeight >= 100, `${name}: document height ${geometry.documentHeight}px`);
  assert.ok(geometry.footerBottom <= geometry.viewportHeight, `${name}: reader footer outside viewport`);
  if (geometry.pdfVisibleHeight !== null) assert.ok(geometry.pdfVisibleHeight >= minimumPageHeight, `${name}: visible PDF stage ${geometry.pdfVisibleHeight}px`);
  if (!expanded) assert.ok(geometry.drawerHeight <= geometry.headingHeight + 2, `${name}: collapsed drawer occupies more than its header`);
  if (expanded) assert.ok(geometry.scrollHeight >= 40, `${name}: annotation scroll area ${geometry.scrollHeight}px`);
  await typography(name, enlarged);
  report.layouts.push({ name, enlarged, expanded, ...geometry });
}

async function annotationContrast(name) {
  const { clip, points } = await drawer().evaluate(element => {
    const { x, y, right, bottom } = element.getBoundingClientRect();
    const clip = { x: Math.floor(x), y: Math.floor(y), width: Math.ceil(right) - Math.floor(x), height: Math.ceil(bottom) - Math.floor(y) };
    const points = [];
    const scrollBox = element.querySelector(".annotations-scroll").getBoundingClientRect();
    const range = document.createRange();
    function sample(owner, node) {
      if (!owner.checkVisibility({ opacityProperty: true }) || owner.closest(":disabled")) return;
      if (node) range.selectNodeContents(node);
      const boxes = node ? range.getClientRects() : [owner.getBoundingClientRect()];
      const color = getComputedStyle(owner).color.match(/\d+/g).map(Number);
      const bounds = owner.getBoundingClientRect();
      const inside = owner.closest(".annotations-scroll") ? scrollBox : { x, y, right, bottom };
      const label = node?.textContent.trim() || owner.getAttribute("aria-label") || owner.tagName;
      for (const box of boxes) {
        const start = Math.max(box.x, bounds.x, inside.x) + 2;
        const end = Math.min(box.right, bounds.right, inside.right) - 2;
        const row = box.y + (node ? box.height / 2 : 12);
        if (start >= end || row <= inside.y + 1 || row >= inside.bottom - 1) continue;
        for (const fraction of [.25, .5, .75]) points.push({ x: Math.floor(start + (end - start) * fraction) - clip.x, y: Math.floor(row) - clip.y, color, label });
      }
    }
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) if (walker.currentNode.textContent.trim()) sample(walker.currentNode.parentElement, walker.currentNode);
    for (const field of element.querySelectorAll("textarea, input")) sample(field);
    return { clip, points };
  });
  const backdrop = await page.screenshot({ clip, scale: "css", style: ".annotations-drawer, .annotations-drawer * { color: transparent !important; caret-color: transparent !important; } .annotations-drawer *::placeholder { color: transparent !important; }" });
  const { data, info } = await sharp(backdrop).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const rendered = points.map(({ x, y, color, label }) => {
    const offset = (y * info.width + x) * info.channels;
    return { label, ratio: contrastRatio(color, [...data.subarray(offset, offset + 3)]) };
  });
  assert.ok(rendered.length >= 6, `${name}: insufficient rendered contrast samples`);
  assert.deepEqual(rendered.filter(({ ratio }) => !(ratio >= 4.5)), [], `${name}: rendered contrast below 4.5:1`);
  report.contrast.push({ name, renderedSamples: rendered.length, renderedMinimum: Math.min(...rendered.map(sample => sample.ratio)) });
}
try {
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  page = await context.newPage();
  page.on("console", msg => { if (msg.type() === "error") report.consoleErrors.push(msg.text()); });
  page.on("pageerror", error => report.pageErrors.push(error.message));
  page.on("requestfailed", request => report.failedRequests.push({ url: request.url(), error: request.failure()?.errorText }));
  page.on("dialog", dialog => dialog.accept());
  await page.goto(origin, { waitUntil: "networkidle" });
  await check("blank default has only functionality, no legacy story", async () => {
    assert.equal(await page.locator(".map-node").count(), 0);
    assert.match(await page.locator("body").innerText(), /Markdown 笔记/);
    assert.doesNotMatch(await page.locator("body").innerText(), /夕阳|学姐|学妹|存在主义|Teenie|第一章/i);
  });
  await check("empty responsive widths and 200 percent text", async () => {
    for (const width of [1440, 1024, 961, 960, 740, 390]) {
      await layout(width, `empty-${width}`);
      await layout(width, `empty-${width}-text200`, true);
    }
    for (const name of ["新建空白笔记", "导入 Markdown / PDF"]) {
      const action = page.getByRole("button", { name, exact: true });
      await action.scrollIntoViewIfNeeded();
      await action.click({ trial: true });
      const box = await action.boundingBox();
      assert.ok(box.y >= 0 && box.y + box.height <= 901, `${name} remains reachable with enlarged text`);
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    await page.setViewportSize({ width: 1440, height: 900 });
  });
  await check("appearance persists, adapts contrast and respects motion settings", async () => {
    const toggle = page.getByRole("button", { name: "切换深浅外观", exact: true });
    const appearance = () => page.locator(".app-shell").getAttribute("data-appearance");
    assert.equal(await appearance(), "light");
    await contrast("light");
    await toggle.click();
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await appearance(), "dark");
    await contrast("dark");
    for (const width of [1440, 1024, 390]) await layout(width, `dark-empty-${width}`);
    await layout(390, "dark-empty-390-text200", true);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    const header = page.locator(".app-header");
    assert.match(await header.evaluate(e => getComputedStyle(e).backdropFilter), /blur\(22px\) saturate\(1.85\)/);
    await header.hover({ position: { x: 28, y: 14 } });
    assert.match(await header.evaluate(e => e.style.getPropertyValue("--mx")), /px$/);
    await page.emulateMedia({ contrast: "more", reducedMotion: "reduce" });
    assert.equal(await header.evaluate(e => getComputedStyle(e).backdropFilter), "none");
    assert.equal(await header.evaluate(e => getComputedStyle(e, "::before").display), "none");
    await page.emulateMedia({ contrast: null, reducedMotion: null });
    await toggle.click();
    assert.equal(await appearance(), "light");
  });
  await check("both separators resize, remember and reset without changing project data", async () => {
    const files = page.getByRole("separator", { name: "调整文件栏宽度" });
    const reader = page.getByRole("separator", { name: "调整阅读栏宽度" });
    const width = async selector => Math.round((await page.locator(selector).boundingBox()).width);
    const initialFiles = await width(".file-sidebar");
    const initialReader = await width(".document-panel");
    const status = await page.locator(".save-status").innerText();
    await files.press("ArrowRight");
    assert.equal(await width(".file-sidebar"), initialFiles + 16);
    const bounds = await reader.boundingBox();
    const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 48, y, { steps: 5 });
    assert.equal(await page.locator(".app-shell").evaluate(e => getComputedStyle(e).userSelect), "none");
    await page.mouse.up();
    assert.equal(await width(".document-panel"), initialReader + 48);
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await width(".file-sidebar"), initialFiles + 16);
    assert.equal(await width(".document-panel"), initialReader + 48);
    await reader.dblclick();
    await files.press("Enter");
    assert.equal(await width(".file-sidebar"), initialFiles);
    assert.equal(await width(".document-panel"), initialReader);
    assert.equal(await page.locator(".save-status").innerText(), status);
    assert.equal(await page.locator(".workspace-grid > *").count(), 3);
  });
  await check("ZIP import restores files and Markdown exactly", async () => {
    await upload(inputArchive);
    await page.getByLabel("节点标题", { exact: true }).waitFor();
    assert.equal(await page.getByLabel("工程名称").inputValue(), project.title);
    assert.equal(await page.locator(".map-node").count(), 3);
    assert.equal(await page.getByLabel("Markdown 正文").inputValue(), markdown);
    await typography("markdown-source", false);
  });
  await check("edit Markdown, preview local image, follow PDF page link", async () => {
    await page.getByLabel("Markdown 正文").fill(revised);
    await page.getByRole("button", { name: "预览", exact: true }).click();
    assert.match(await page.getByLabel("Markdown 预览").innerText(), /Added in browser/);
    await page.waitForFunction(() => document.querySelector(".markdown-image")?.naturalWidth === 1);
    await page.getByRole("link", { name: "second reference page" }).click();
    await pdfReady(2);
    assert.equal(await page.getByLabel("PDF 页码").inputValue(), "2");
    await typography("pdf-reader", false);
    await shot("pdf-page2");
    await page.getByRole("button", { name: "上一页", exact: true }).click();
    await pdfReady(1);
    await page.getByLabel("PDF 页码").fill("1");
    await page.getByRole("button", { name: "下一页", exact: true }).click();
    await pdfReady(2);
  });
  await check("create PDF page association, hierarchy, inherited color and override", async () => {
    await fileSelect("Research note");
    await relations();
    await page.getByLabel("分支颜色 #496fa3", { exact: true }).click();
    await page.getByLabel("关联目标").selectOption("Reference PDF");
    await page.getByLabel("引用页码").fill("2");
    await page.getByLabel("关系名称").fill("Supporting evidence");
    await page.getByRole("button", { name: "建立关联", exact: true }).click();
    await fileSelect("Related note");
    await relations();
    await page.getByLabel("父节点").selectOption("Research note");
    const relatedCard = page.locator(".map-node").filter({ has: page.getByRole("button", { name: "移动 Related note", exact: true }) });
    assert.equal(await relatedCard.evaluate(e => getComputedStyle(e).borderTopColor), "rgb(73, 111, 163)");
    await page.getByLabel("分支颜色 #a3643e", { exact: true }).click();
    assert.equal(await relatedCard.evaluate(e => getComputedStyle(e).borderTopColor), "rgb(163, 100, 62)");
    await page.getByLabel("文档旁注").fill("Synthetic annotation retained on reopen.");
    assert.equal(await page.locator(".parent-line").count(), 1);
    assert.equal(await page.locator(".reference-line").count(), 1);
    await typography("relationship-inspector", false);
    await shot("relationship-inspector");
  });
  await check("pointer drag and keyboard movement persist positions", async () => {
    const handle = page.getByRole("button", { name: "移动 Research note", exact: true });
    const box = await handle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 50, box.y + box.height / 2 + 30, { steps: 5 });
    await page.mouse.up();
    await handle.focus();
    await page.keyboard.press("ArrowRight");
    const card = page.locator(".map-node").filter({ has: handle });
    assert.equal(await card.evaluate(e => e.style.left), "110px");
    assert.equal(await card.evaluate(e => e.style.top), "80px");
  });
  await check("panning empty canvas preserves graph and text selection", async () => {
    const scroll = page.locator(".map-scroll");
    const initial = await page.locator(".map-node").evaluateAll(nodes => nodes.map(node => [node.style.left, node.style.top]));
    const box = await scroll.boundingBox();
    const x = box.x + box.width * .65, y = box.y + box.height * .76;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 90, y - 40, { steps: 5 });
    assert.ok(await scroll.evaluate(e => e.scrollLeft >= 85));
    assert.equal(await page.evaluate(() => getSelection().toString()), "");
    await page.mouse.up();
    assert.equal(await page.locator("[data-dragging]").count(), 0);
    assert.equal(await page.getByLabel("文档旁注").evaluate(e => getComputedStyle(e).userSelect), "auto");
    assert.deepEqual(await page.locator(".map-node").evaluateAll(nodes => nodes.map(node => [node.style.left, node.style.top])), initial);
    await scroll.evaluate(e => e.scrollTo(0, 0));
  });
  let exported;
  let exportedProject;
  await check("export preserves Markdown, PDF bytes, image and graph metadata", async () => {
    const pending = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出工程", exact: true }).click();
    const download = await pending;
    const path = await download.path();
    exported = await readFile(path);
    const entries = unzipSync(exported);
    assert.deepEqual(Object.keys(entries).sort(), Object.keys(files).sort());
    assert.equal(strFromU8(entries["notes/note.md"]), revised);
    assert.deepEqual(Buffer.from(entries["sources/reference.pdf"]), pdf);
    assert.deepEqual(Buffer.from(entries["assets/test.png"]), png);
    exportedProject = JSON.parse(strFromU8(entries["workspace.json"]));
    assert.deepEqual(exportedProject.nodes[0].position, { x: 110, y: 80 });
    assert.equal(exportedProject.nodes[1].page, 2);
    assert.equal(exportedProject.nodes[2].parentId, "Research note");
    assert.equal(exportedProject.nodes[2].color, "#a3643e");
    assert.equal(exportedProject.nodes[2].note, "Synthetic annotation retained on reopen.");
    assert.equal(exportedProject.links[0].targetPage, 2);
    assert.equal(exportedProject.links[0].label, "Supporting evidence");
  });
  await check("exported ZIP reopens with content and graph intact", async () => {
    await upload(exported, "roundtrip.zip");
    await page.getByRole("button", { name: "源码", exact: true }).click();
    assert.equal(await page.getByLabel("Markdown 正文").inputValue(), revised);
    assert.equal(await page.locator(".parent-line").count(), 1);
    assert.equal(await page.locator(".reference-line").count(), 1);
    const card = page.locator(".map-node").filter({ has: page.getByRole("button", { name: "移动 Research note", exact: true }) });
    assert.equal(await card.evaluate(e => e.style.left), "110px");
    await page.getByRole("button", { name: "线性", exact: true }).click();
    assert.equal(await page.locator(".linear-article").count(), 2);
    await page.waitForFunction(() => document.querySelector(".linear-article .markdown-image")?.naturalWidth === 1);
    await typography("linear-reading", false);
    await shot("linear-reading");
    await page.locator(".article-references").getByRole("button").first().click();
    await pdfReady(2);
    await page.getByRole("button", { name: "Map", exact: true }).click();
  });
  await check("populated responsive layouts and text enlargement", async () => {
    for (const width of [1440, 1024, 961, 960, 740, 390]) {
      await page.setViewportSize({ width, height: 900 });
      if (width <= 960) await page.getByRole("button", { name: "结构", exact: true }).click();
      await layout(width, `populated-${width}`);
      if (width <= 960) { await page.getByRole("button", { name: "阅读 / 编辑", exact: true }).click(); await pdfReady(2); await shot(`reader-${width}`); }
      await layout(width, `populated-${width}-text200`, true);
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    await page.setViewportSize({ width: 1440, height: 900 });
  });
  await check("both appearances render map, relationship and Markdown preview at responsive widths", async () => {
    const toggle = page.getByRole("button", { name: "切换深浅外观", exact: true });
    await fileSelect("Research note");
    await page.getByRole("button", { name: "预览", exact: true }).click();
    for (const theme of ["light", "dark"]) {
      if (theme === "dark") await toggle.click();
      for (const width of [1440, 1024, 390]) {
        await page.setViewportSize({ width, height: 900 });
        if (width <= 960) await page.getByRole("button", { name: "结构", exact: true }).click();
        await layout(width, `${theme}-map-preview-${width}`);
        if (width <= 960) {
          await page.getByRole("button", { name: "阅读 / 编辑", exact: true }).click();
          await layout(width, `${theme}-preview-${width}`);
        }
      }
      await layout(390, `${theme}-preview-390-text200`, true);
      await page.getByRole("button", { name: "结构", exact: true }).click();
      await layout(390, `${theme}-map-390-text200`, true);
      await layout(1440, `${theme}-map-preview-1440-text200`, true);
      await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    }
    await fileSelect("Reference PDF");
    await pdfReady(2);
    await typography("dark-pdf-reader", false);
    await shot("dark-pdf-reader");
    await toggle.click();
  });
  await check("malformed manifest is rejected without replacing current workspace", async () => {
    await upload(Buffer.from(zipSync({ "workspace.json": strToU8("{not-json") })), "invalid.zip");
    await page.locator(".message-bar[role=alert]").waitFor();
    assert.match(await page.locator(".message-bar[role=alert]").innerText(), /不是有效的 JSON/);
    assert.equal(await page.locator(".map-node").count(), 3);
  });
  await check("switching PDF documents preserves target page across different lengths", async () => {
    const switching = { ...project, nodes: [node("Short PDF", "pdf", "sources/short.pdf", 40, 50), { ...project.nodes[1], page: 2 }], links: [] };
    await upload(Buffer.from(zipSync({ "workspace.json": strToU8(JSON.stringify(switching)), "sources/short.pdf": makePDF(1), "sources/reference.pdf": pdf })), "switching.zip");
    await page.locator('canvas[aria-label="PDF 第 1 页，共 1 页"]').waitFor({ state: "visible", timeout: 20000 });
    await fileSelect("Reference PDF");
    await pdfReady(2);
    assert.equal(await page.getByLabel("PDF 页码").inputValue(), "2");
  });
  await check("missing PDF produces warning, empty reader and blocked export", async () => {
    const missing = { ...files }; delete missing["sources/reference.pdf"];
    await upload(Buffer.from(zipSync(missing)), "missing-pdf.zip");
    await page.waitForFunction(() => document.querySelector(".message-bar")?.textContent.includes("缺少文件"));
    await fileSelect("Reference PDF");
    assert.match(await page.locator(".pdf-reader").innerText(), /未找到这份 PDF/);
    await page.getByRole("button", { name: "导出工程", exact: true }).click();
    await page.locator(".message-bar[role=alert]").waitFor();
    assert.match(await page.locator(".message-bar[role=alert]").innerText(), /缺少 PDF，未执行保存/);
    await shot("missing-pdf-error");
  });
  await check("fresh note plus direct Markdown/PDF/image imports and duplicate preservation", async () => {
    await page.getByRole("button", { name: "新工程", exact: true }).click();
    await page.getByRole("button", { name: "新建空白笔记", exact: true }).click();
    await page.getByLabel("节点标题", { exact: true }).fill("Fresh note");
    await page.getByLabel("Markdown 正文").fill("# Fresh browser note\n\nWritten from scratch.\n");
    const directMarkdown = "# Imported note\n\n[Page two](source.pdf#page=2)\n\n![Local figure](loose.png)\n";
    await page.getByLabel("导入文件", { exact: true }).setInputFiles([
      { name: "imported.md", mimeType: "text/markdown", buffer: Buffer.from(directMarkdown) },
      { name: "source.pdf", mimeType: "application/pdf", buffer: pdf },
      { name: "loose.png", mimeType: "image/png", buffer: png },
      { name: "spare.png", mimeType: "image/png", buffer: png },
    ]);
    await page.waitForFunction(() => document.querySelectorAll(".map-node").length === 3);
    assert.equal(await page.getByLabel("Markdown 正文").inputValue(), directMarkdown);
    assert.equal(await page.locator(".reference-line").count(), 1);
    await page.getByLabel("导入文件", { exact: true }).setInputFiles({ name: "IMPORTED.md", mimeType: "text/markdown", buffer: Buffer.from("This duplicate must not overwrite original.") });
    await page.waitForFunction(() => document.querySelector(".message-bar")?.textContent.includes("跳过同名文件"));
    assert.equal(await page.locator(".map-node").count(), 3);
    assert.equal(await page.getByLabel("Markdown 正文").inputValue(), directMarkdown);
    const pending = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出工程", exact: true }).click();
    const directExport = await readFile(await (await pending).path());
    const directEntries = unzipSync(directExport);
    const directProject = JSON.parse(strFromU8(directEntries["workspace.json"]));
    const createdNode = directProject.nodes.find(node => node.title === "Fresh note");
    assert.equal(strFromU8(directEntries[createdNode.path]), "# Fresh browser note\n\nWritten from scratch.\n");
    assert.equal(strFromU8(directEntries["imported.md"]), directMarkdown);
    assert.deepEqual(Buffer.from(directEntries["source.pdf"]), pdf);
    assert.deepEqual(Buffer.from(directEntries["spare.png"]), png);
    assert.ok(directProject.resources.includes("spare.png"), "unreferenced imported image is listed as a retained resource");
    await upload(directExport, "direct-import-roundtrip.zip");
    await page.waitForFunction(() => document.querySelectorAll(".map-node").length === 3);
    const nextExport = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出工程", exact: true }).click();
    const reopenedEntries = unzipSync(await readFile(await (await nextExport).path()));
    assert.deepEqual(Buffer.from(reopenedEntries["spare.png"]), png);
  });
  await check("unsafe direct filename is rejected and workspace retained", async () => {
    await page.getByLabel("导入文件", { exact: true }).setInputFiles({ name: "bad:name.md", mimeType: "text/markdown", buffer: Buffer.from("Unsafe filename") });
    await page.locator(".message-bar[role=alert]").waitFor();
    assert.match(await page.locator(".message-bar[role=alert]").innerText(), /不安全的文件路径/);
    assert.equal(await page.locator(".map-node").count(), 3);
  });
  await check("missing prototype-name resources render safely in a root Markdown file", async () => {
    await page.getByRole("button", { name: "新工程", exact: true }).click();
    await page.getByLabel("导入文件", { exact: true }).setInputFiles({
      name: "note.md", mimeType: "text/markdown",
      buffer: Buffer.from("# Missing resource regression\n\n![缺失图](toString)\n\n[缺失附件](constructor)\n"),
    });
    await page.waitForFunction(() => document.querySelectorAll(".map-node").length === 1);
    await page.getByRole("button", { name: "预览", exact: true }).click();
    await page.locator(".doc-missing-image").waitFor();
    assert.match(await page.locator(".doc-missing-image").innerText(), /缺失图 · 无法显示图片（toString）/);
    assert.equal(await page.locator(".doc-unavailable-link").innerText(), "缺失附件");
    assert.equal(await page.getByRole("link", { name: "缺失附件", exact: true }).count(), 0);
    assert.equal(await page.locator(".markdown-image").count(), 0);
    await typography("missing-markdown-resources", false);
    await shot("missing-prototype-resources");
  });
  const sourceQuote = "First observation";
  const previewQuote = "Second observation";
  const sourceBody = "补充核对第一项观察。\n保留正文换行。";
  const previewBody = "复核第二项观察。";
  const pdfBody = "对照第二页的资料。";
  await check("Markdown source and preview selections become editable, independently foldable annotations", async () => {
    await upload(inputArchive);
    await fileSelect("Research note");
    await page.getByRole("button", { name: "源码", exact: true }).click();
    await page.getByLabel("Markdown 正文").evaluate((editor, quote) => {
      editor.focus();
      const start = editor.value.indexOf(quote);
      editor.setSelectionRange(start, start + quote.length);
    }, sourceQuote);
    assert.equal(await drawerToggle().getAttribute("aria-expanded"), "false");
    await addAnnotation("初始正文", { quote: sourceQuote });
    assert.equal(await drawerToggle().getAttribute("aria-expanded"), "true");
    await annotationCards().first().getByLabel("批注正文").fill(sourceBody);
    await page.getByRole("button", { name: "预览", exact: true }).click();
    await page.locator(".markdown-preview-wrap").getByText(previewQuote, { exact: true }).evaluate(text => {
      const range = new Range();
      range.selectNodeContents(text);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    });
    await addAnnotation(previewBody, { quote: previewQuote });
    await drawer().getByRole("button", { name: "全部折叠", exact: true }).click();
    assert.deepEqual(await annotationCards().locator(".annotation-card-toggle").evaluateAll(items => items.map(item => item.getAttribute("aria-expanded"))), ["false", "false"]);
    await drawer().getByRole("button", { name: "全部展开", exact: true }).click();
    assert.deepEqual(await annotationCards().locator(".annotation-card-toggle").evaluateAll(items => items.map(item => item.getAttribute("aria-expanded"))), ["true", "true"]);
    const sourceCard = annotationCards().filter({ hasText: sourceQuote });
    await sourceCard.getByRole("button", { name: "折叠第 2 条批注", exact: true }).press("Enter");
    await sourceCard.getByLabel("批注正文").waitFor({ state: "hidden" });
    await sourceCard.getByRole("button", { name: "展开第 2 条批注", exact: true }).press("Space");
    assert.equal(await sourceCard.getByLabel("批注正文").inputValue(), sourceBody);
    await sourceCard.getByRole("button", { name: "折叠第 2 条批注", exact: true }).click();
    await drawerToggle().click();
    await drawer().locator(".annotations-scroll").waitFor({ state: "hidden" });
    await drawerToggle().click();
    await drawer().locator(".annotations-scroll").waitFor();
    await addAnnotation("这条批注将删除。");
    await annotationCards().first().getByRole("button", { name: "删除第 1 条批注", exact: true }).click();
    assert.equal(await annotationCards().count(), 2);
    assert.match(await page.locator(".map-node .node-content").filter({ hasText: "Research note" }).innerText(), /2 条批注/);
    assert.match(await page.locator(".reader-footer").innerText(), /2 条批注/);
    assert.doesNotMatch(await page.locator(".map-node .node-content").filter({ hasText: "Related note" }).innerText(), /条批注/);
    await page.getByRole("button", { name: "源码", exact: true }).click();
    assert.equal(await page.getByLabel("Markdown 正文").inputValue(), markdown);
  });
  await check("PDF annotations capture the active page, support page editing and jump from a collapsed card", async () => {
    await fileSelect("Reference PDF");
    await pdfReady(1);
    await page.getByRole("button", { name: "下一页", exact: true }).click();
    await pdfReady(2);
    await addAnnotation(pdfBody, { pdfPage: 2 });
    const card = annotationCards().first();
    await card.getByLabel("摘录").fill("第二页摘录");
    await card.getByLabel("PDF 页码").fill("1");
    await card.getByRole("button", { name: "跳转到 PDF 第 1 页", exact: true }).click();
    await pdfReady(1);
    await card.getByLabel("PDF 页码").fill("2");
    await card.getByRole("button", { name: "折叠第 1 条批注", exact: true }).click();
    await card.getByRole("button", { name: "跳转到 PDF 第 2 页", exact: true }).click();
    await pdfReady(2);
  });
  await check("linear reading expands article annotations and opens their editor", async () => {
    await page.getByRole("button", { name: "线性", exact: true }).click();
    const article = page.locator(".linear-article").filter({ has: page.getByRole("heading", { name: "Research note", exact: true }) });
    const section = article.locator(".article-annotations");
    const toggle = section.locator(".annotations-toggle");
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    await toggle.click();
    await section.getByText(previewBody, { exact: true }).waitFor();
    await section.getByRole("button", { name: "展开第 2 条批注", exact: true }).click();
    await section.getByText(sourceBody, { exact: false }).waitFor();
    await section.getByRole("button", { name: "折叠第 2 条批注", exact: true }).click();
    await shot("annotations-linear");
    await toggle.click();
    await section.locator(".annotation-list").waitFor({ state: "hidden" });
    await toggle.click();
    await section.getByRole("button", { name: "编辑批注", exact: true }).click();
    assert.equal(await drawerToggle().getAttribute("aria-expanded"), "true");
    assert.equal(await page.getByLabel("节点标题").inputValue(), "Research note");
    await page.getByRole("button", { name: "Map", exact: true }).click();
  });
  await check("ZIP roundtrip preserves annotations, PDF pages, fold states and original bytes", async () => {
    const pending = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出工程", exact: true }).click();
    const archivePath = join(artifacts, "annotations-roundtrip.zip");
    await (await pending).saveAs(archivePath);
    const archive = await readFile(archivePath);
    const entries = unzipSync(archive);
    assert.equal(strFromU8(entries["notes/note.md"]), markdown);
    assert.deepEqual(Buffer.from(entries["sources/reference.pdf"]), pdf);
    const snapshot = JSON.parse(strFromU8(entries["workspace.json"]));
    const expected = [
      [{ body: previewBody, quote: previewQuote, collapsed: false }, { body: sourceBody, quote: sourceQuote, collapsed: true }],
      [{ body: pdfBody, quote: "第二页摘录", page: 2, collapsed: true }],
    ];
    assert.deepEqual(snapshot.nodes.slice(0, 2).map(node => node.annotations.map(({ id, createdAt, ...item }) => {
      assert.ok(id);
      assert.equal(new Date(createdAt).toISOString(), createdAt);
      return item;
    })), expected);
    assert.equal(Object.hasOwn(snapshot.nodes[2], "annotations"), false);
    await upload(archive, "annotations-reopened.zip");
    await fileSelect("Research note");
    if (await drawerToggle().getAttribute("aria-expanded") === "false") await drawerToggle().click();
    assert.equal(await annotationCards().first().getByLabel("批注正文").inputValue(), previewBody);
    assert.equal(await annotationCards().first().getByLabel("摘录").inputValue(), previewQuote);
    await annotationCards().nth(1).getByRole("button", { name: "展开第 2 条批注", exact: true }).click();
    assert.equal(await annotationCards().nth(1).getByLabel("批注正文").inputValue(), sourceBody);
    assert.equal(await annotationCards().nth(1).getByLabel("摘录").inputValue(), sourceQuote);
    await annotationCards().nth(1).getByRole("button", { name: "折叠第 2 条批注", exact: true }).click();
    await fileSelect("Reference PDF");
    await pdfReady(2);
    await drawerToggle().click();
    const card = annotationCards().first();
    await card.getByRole("button", { name: "跳转到 PDF 第 2 页", exact: true }).waitFor();
    await card.getByRole("button", { name: "展开第 1 条批注", exact: true }).click();
    assert.equal(await card.getByLabel("批注正文").inputValue(), pdfBody);
    assert.equal(await card.getByLabel("摘录").inputValue(), "第二页摘录");
    assert.equal(await card.getByLabel("PDF 页码").inputValue(), "2");
  });
  await check("both appearances retain usable Markdown and PDF drawers at all widths and 200 percent text", async () => {
    const appearance = page.getByRole("button", { name: "切换深浅外观", exact: true });
    for (const theme of ["light", "dark"]) {
      if (theme === "dark") await appearance.click();
      for (const kind of ["markdown", "pdf"]) {
        await page.setViewportSize({ width: 1440, height: 900 });
        await fileSelect(kind === "markdown" ? "Research note" : "Reference PDF");
        if (kind === "pdf") await pdfReady(2);
        for (const width of [1440, 1024, 961, 960, 740, 390]) {
          await page.setViewportSize({ width, height: 900 });
          for (const enlarged of [false, true]) {
            await page.evaluate(enlarged => { document.documentElement.style.fontSize = enlarged ? "32px" : ""; }, enlarged);
            for (const expanded of [false, true]) {
              if ((await drawerToggle().getAttribute("aria-expanded") === "true") !== expanded) {
                await drawerToggle().click();
                await drawer().locator(".annotations-scroll").waitFor({ state: expanded ? "visible" : "hidden" });
                await settleAnimations(drawer());
              }
              if (expanded) await drawer().locator(".annotations-scroll").evaluate(element => { element.scrollTop = 0; });
              await page.mouse.move(0, 0);
              const name = `annotations-${theme}-${kind}-${width}-${expanded ? "open" : "closed"}${enlarged ? "-text200" : ""}`;
              await annotationLayout(name, expanded, enlarged, 50);
              await annotationContrast(name);
              if ((width === 1440 || width === 390) && (!enlarged || width === 390)) await shot(name);
              if (width === 390 && enlarged && expanded) {
                const body = annotationCards().first().getByLabel("批注正文");
                await body.scrollIntoViewIfNeeded();
                await body.press("Home");
                const field = await body.evaluate(element => {
                  const field = element.getBoundingClientRect();
                  const scroll = element.closest(".annotations-scroll").getBoundingClientRect();
                  return { visibleHeight: Math.min(field.bottom, scroll.bottom) - Math.max(field.top, scroll.top), lineHeight: parseFloat(getComputedStyle(element).lineHeight), focusVisible: element.matches(":focus-visible") };
                });
                assert.ok(field.visibleHeight >= field.lineHeight && field.focusVisible, `${name}: enlarged annotation body remains readable and keyboard-accessible`);
                await shot(`${name}-body`);
                await body.blur();
              }
            }
          }
        }
        await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
      }
    }
    const cdp = await context.newCDPSession(page);
    for (const feature of ["prefers-reduced-transparency", "prefers-contrast", "prefers-reduced-motion"]) {
      const value = feature === "prefers-contrast" ? "more" : "reduce";
      await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: feature, value }] });
      assert.ok(await page.evaluate(({ feature, value }) => matchMedia(`(${feature}: ${value})`).matches, { feature, value }));
      if (feature === "prefers-reduced-motion") assert.equal(await drawerToggle().evaluate(button => getComputedStyle(button).transitionDuration), "0s");
      else assert.equal(await drawer().evaluate(element => getComputedStyle(element).backgroundImage), "none");
      await settleAnimations(drawer());
      await annotationContrast(`annotations-${feature}`);
    }
    await cdp.send("Emulation.setEmulatedMedia", { features: [] });
    await cdp.detach();
  });
  await check("Apple interaction feel: segmented thumbs, interruptible drawers, drag lift, cross-gap separators and motion gating", async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    await page.getByRole("button", { name: "切换深浅外观", exact: true }).click();
    await fileSelect("Research note");
    await page.getByRole("button", { name: "源码", exact: true }).click();

    // 1) CSS hover gating, zero ease-in, zero transition: all
    const cssAudit = await page.evaluate(() => {
      const bareHover = [];
      const badTiming = [];
      function walk(rules, inFineHover) {
        for (const rule of rules) {
          if (rule.type === CSSRule.MEDIA_RULE) {
            const text = rule.conditionText || rule.media?.mediaText || "";
            walk(rule.cssRules, inFineHover || (text.includes("hover: hover") && text.includes("pointer: fine")));
          } else if ("cssRules" in rule && rule.cssRules) {
            walk(rule.cssRules, inFineHover);
          } else if (rule.type === CSSRule.STYLE_RULE) {
            if (rule.selectorText.includes(":hover") && !inFineHover) bareHover.push(rule.selectorText);
            const transition = rule.style.getPropertyValue("transition");
            const prop = rule.style.getPropertyValue("transition-property");
            if (prop === "all" || /\ball\b/.test(transition) || /\bease-in\b(?!-out)/.test(transition)) {
              badTiming.push({ selector: rule.selectorText, transition, prop });
            }
          }
        }
      }
      for (const sheet of document.styleSheets) {
        try { walk(sheet.cssRules, false); } catch { /* skip cross-origin if any */ }
      }
      return { bareHover, badTiming };
    });
    assert.deepEqual(cssAudit.bareHover, [], "all :hover rules must be gated behind @media (hover: hover) and (pointer: fine)");
    assert.deepEqual(cssAudit.badTiming, [], "no transition: all or ease-in rules allowed");

    // 2) Segmented control sliding thumb tracking (100%, count change, 200% text, mobile tabs)
    async function assertThumbAligned(locator, label) {
      await locator.evaluate(container => new Promise(resolve => {
        const checkReady = () => {
          if (container.dataset.measured === "true" && container.dataset.ready === "true") resolve();
          else requestAnimationFrame(checkReady);
        };
        requestAnimationFrame(checkReady);
      }));
      await settleAnimations(locator);
      const metrics = await locator.evaluate(container => {
        const thumb = container.querySelector(":scope > .segment-thumb");
        const active = container.querySelector('button[aria-pressed="true"]');
        const thumbBox = thumb.getBoundingClientRect();
        const activeBox = active.getBoundingClientRect();
        return {
          tag: thumb.tagName,
          ariaHidden: thumb.getAttribute("aria-hidden"),
          measured: container.dataset.measured,
          ready: container.dataset.ready,
          dx: Math.abs(thumbBox.x - activeBox.x),
          dy: Math.abs(thumbBox.y - activeBox.y),
          dw: Math.abs(thumbBox.width - activeBox.width),
          dh: Math.abs(thumbBox.height - activeBox.height),
        };
      });
      assert.equal(metrics.tag, "SPAN", `${label}: thumb must not be a button`);
      assert.equal(metrics.ariaHidden, "true", `${label}: thumb must be aria-hidden`);
      assert.equal(metrics.measured, "true", `${label}: thumb measured`);
      assert.equal(metrics.ready, "true", `${label}: thumb ready`);
      assert.ok(metrics.dx <= 2 && metrics.dy <= 2 && metrics.dw <= 2 && metrics.dh <= 2, `${label}: thumb misaligned ${JSON.stringify(metrics)}`);
    }
    const viewTabs = page.locator(".view-tabs");
    const readerSeg0 = page.locator(".reader-tabs .reader-segments").nth(0);
    const readerSeg1 = page.locator(".reader-tabs .reader-segments").nth(1);
    const mobileTabs = page.locator(".mobile-tabs");
    await assertThumbAligned(viewTabs, "view-tabs map");
    await assertThumbAligned(readerSeg0, "reader content/relations");
    await assertThumbAligned(readerSeg1, "reader source/preview");
    await page.locator(".reader-tabs").getByRole("button", { name: /^关联/ }).click();
    await assertThumbAligned(readerSeg0, "reader relations active");
    await page.getByLabel("关联目标").selectOption("Related note");
    await page.getByLabel("关系名称").fill("Feel check link");
    await page.getByRole("button", { name: "建立关联", exact: true }).click();
    await assertThumbAligned(readerSeg0, "reader relations after count change");
    const beforeEnlargedHeight = await viewTabs.locator("> .segment-thumb").evaluate(el => el.getBoundingClientRect().height);
    await page.evaluate(() => { document.documentElement.style.fontSize = "32px"; });
    await page.waitForFunction(prev => {
      const vt = document.querySelector(".view-tabs");
      const thumb = vt?.querySelector(":scope > .segment-thumb");
      return thumb && thumb.getBoundingClientRect().height > prev + 4 && vt.dataset.ready === "true";
    }, beforeEnlargedHeight);
    await assertThumbAligned(viewTabs, "view-tabs 200%");
    await assertThumbAligned(readerSeg0, "reader relations 200%");
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    await page.setViewportSize({ width: 390, height: 900 });
    await assertThumbAligned(mobileTabs, "mobile-tabs 390px");
    await page.getByRole("button", { name: "文件", exact: true }).click();
    await assertThumbAligned(mobileTabs, "mobile-tabs files active");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForFunction(prev => {
      const vt = document.querySelector(".view-tabs");
      const thumb = vt?.querySelector(":scope > .segment-thumb");
      return thumb && Math.abs(thumb.getBoundingClientRect().height - prev) <= 2 && vt.dataset.ready === "true";
    }, beforeEnlargedHeight);
    await page.locator(".reader-tabs").getByRole("button", { name: "内容", exact: true }).click();

    // 3) Cross-gap separator hit-testing & file search clear button
    const sepHits = await page.evaluate(() => {
      const files = document.querySelector(".file-sidebar").getBoundingClientRect();
      const map = document.querySelector(".map-panel").getBoundingClientRect();
      const reader = document.querySelector(".document-panel").getBoundingClientRect();
      const leftGapX = (files.right + map.left) / 2;
      const rightGapX = (map.right + reader.left) / 2;
      const midY = map.top + map.height / 2;
      const leftEl = document.elementFromPoint(leftGapX, midY);
      const rightEl = document.elementFromPoint(rightGapX, midY);
      return {
        leftIsSep: leftEl?.matches(".pane-separator.files") ?? false,
        leftCursor: leftEl ? getComputedStyle(leftEl).cursor : "",
        rightIsSep: rightEl?.matches(".pane-separator.reader") ?? false,
        rightCursor: rightEl ? getComputedStyle(rightEl).cursor : "",
      };
    });
    assert.deepEqual(sepHits, { leftIsSep: true, leftCursor: "col-resize", rightIsSep: true, rightCursor: "col-resize" }, "separators must catch pointer hits in the 8px gap");

    await page.getByLabel("搜索文件").fill("Research");
    await page.getByRole("button", { name: "清空搜索", exact: true }).click();
    assert.equal(await page.getByLabel("搜索文件").inputValue(), "");
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "搜索文件");

    // 4) Interruptible two-level collapsible annotations (~30% mid-transition reversal + rapid toggle)
    if (await drawerToggle().getAttribute("aria-expanded") === "true") {
      await drawerToggle().click();
      await drawer().locator(".annotations-scroll").waitFor({ state: "hidden" });
      await settleAnimations(drawer());
    }
    await drawerToggle().click();
    await page.waitForTimeout(60);
    await drawerToggle().click();
    assert.equal(await drawerToggle().getAttribute("aria-expanded"), "false");
    await drawer().locator(".annotations-scroll").waitFor({ state: "hidden" });
    await settleAnimations(drawer());
    const closedDrawer = await drawer().evaluate(el => ({
      drawerHeight: el.getBoundingClientRect().height,
      headingHeight: el.firstElementChild.getBoundingClientRect().height,
      inert: el.querySelector(".annotations-scroll").inert,
    }));
    assert.ok(closedDrawer.drawerHeight <= closedDrawer.headingHeight + 2 && closedDrawer.inert === true, `interrupted drawer close failed: ${JSON.stringify(closedDrawer)}`);

    for (let i = 0; i < 5; i++) await drawerToggle().click();
    assert.equal(await drawerToggle().getAttribute("aria-expanded"), "true");
    await drawer().locator(".annotations-scroll").waitFor({ state: "visible" });
    await settleAnimations(drawer());
    const openDrawer = await drawer().evaluate(el => ({
      scrollHeight: el.querySelector(".annotations-scroll").clientHeight,
      inert: el.querySelector(".annotations-scroll").inert,
    }));
    assert.ok(openDrawer.scrollHeight >= 40 && openDrawer.inert === false, `rapid drawer toggle failed: ${JSON.stringify(openDrawer)}`);

    const firstCard = annotationCards().first();
    const firstToggle = firstCard.locator(".annotation-card-toggle");
    if (await firstToggle.getAttribute("aria-expanded") === "false") {
      await firstToggle.click();
      await settleAnimations(firstCard);
    }
    await firstToggle.click();
    await page.waitForTimeout(60);
    await firstToggle.click();
    assert.equal(await firstToggle.getAttribute("aria-expanded"), "true");
    await settleAnimations(firstCard);
    assert.equal(await firstCard.locator(".annotation-collapse").evaluate(el => el.inert), false);
    assert.equal(await firstCard.getByLabel("批注正文").isVisible(), true);

    for (let i = 0; i < 5; i++) await firstToggle.click();
    assert.equal(await firstToggle.getAttribute("aria-expanded"), "false");
    await firstCard.getByLabel("批注正文").waitFor({ state: "hidden" });
    await settleAnimations(firstCard);
    const collapsedCard = await firstCard.evaluate(el => ({
      inert: el.querySelector(".annotation-collapse").inert,
      leakedFocus: el.querySelector(".annotation-collapse").contains(document.activeElement),
    }));
    assert.deepEqual(collapsedCard, { inert: true, leakedFocus: false });

    // 5) Map node drag physics: lifts upward with scale > 1 without dropping back to 0px
    const handle = page.getByRole("button", { name: "移动 Research note", exact: true });
    const card = page.locator(".map-node").filter({ has: handle });
    const box = await handle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 12, box.y + box.height / 2 + 8, { steps: 3 });
    await settleAnimations(card);
    const dragTransform = await card.evaluate(el => {
      const style = getComputedStyle(el);
      const matrix = new DOMMatrixReadOnly(style.transform === "none" ? undefined : style.transform);
      return { scaleX: matrix.a, translateY: matrix.m42, zIndex: style.zIndex, transitionProperty: style.transitionProperty };
    });
    await page.mouse.up();
    await settleAnimations(card);
    assert.ok(dragTransform.scaleX > 1.01 && dragTransform.translateY <= -2, `dragged map node should lift instead of sinking: ${JSON.stringify(dragTransform)}`);
    assert.equal(dragTransform.zIndex, "4");
    assert.doesNotMatch(dragTransform.transitionProperty, /\bleft\b|\btop\b|\bborder-top-color\b/);

    // 6) prefers-reduced-motion: 0s transitions, no drag/hover transforms, fallback segment highlight (incl. hover)
    const motionCdp = await context.newCDPSession(page);
    await motionCdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    const activeTab = page.locator('.view-tabs button[aria-pressed="true"]');
    const reducedState = await page.evaluate(() => {
      const thumb = document.querySelector(".view-tabs > .segment-thumb");
      const activeBtn = document.querySelector('.view-tabs button[aria-pressed="true"]');
      const node = document.querySelector(".map-node");
      const drawerEl = document.querySelector(".annotations-drawer");
      return {
        drawerDuration: getComputedStyle(drawerEl).transitionDuration,
        nodeDuration: getComputedStyle(node).transitionDuration,
        buttonDuration: getComputedStyle(activeBtn).transitionDuration,
        thumbDisplay: getComputedStyle(thumb).display,
        activeBg: getComputedStyle(activeBtn).backgroundColor,
        activeBorder: getComputedStyle(activeBtn).borderTopColor,
      };
    });
    assert.equal(reducedState.drawerDuration, "0s");
    assert.equal(reducedState.nodeDuration, "0s");
    assert.equal(reducedState.buttonDuration, "0s");
    assert.equal(reducedState.thumbDisplay, "none");
    assert.notEqual(reducedState.activeBg, "rgba(0, 0, 0, 0)");
    assert.notEqual(reducedState.activeBorder, "rgba(0, 0, 0, 0)");
    await activeTab.hover();
    const hoveredReduced = await activeTab.evaluate(button => ({
      bg: getComputedStyle(button).backgroundColor,
      border: getComputedStyle(button).borderTopColor,
    }));
    assert.equal(hoveredReduced.bg, reducedState.activeBg, "reduced-motion active segment must keep highlight background on hover");
    assert.equal(hoveredReduced.border, reducedState.activeBorder, "reduced-motion active segment must keep highlight border on hover");
    await page.mouse.move(0, 0);
    await motionCdp.send("Emulation.setEmulatedMedia", { features: [] });
    await motionCdp.detach();
  });

  const denseProject = {
    format: "zhijian",
    version: 2,
    title: "Dense link label layout",
    nodes: [
      node("Draft A", "markdown", "notes/a.md", 40, 40),
      node("Draft B", "markdown", "notes/b.md", 40, 220),
      node("Draft C", "markdown", "notes/c.md", 40, 400),
      node("Draft D", "markdown", "notes/d.md", 40, 580),
      node("Source 1", "pdf", "sources/s1.pdf", 520, 40),
      node("Source 2", "pdf", "sources/s2.pdf", 520, 220),
      node("Source 3", "markdown", "notes/s3.md", 520, 400),
      node("Source 4", "markdown", "notes/s4.md", 520, 580),
    ],
    links: [
      { id: "l1", source: "Draft A", target: "Source 2", targetPage: 1, label: "核心论证依据 Core thesis" },
      { id: "l2", source: "Draft A", target: "Source 3", label: "结构对照与方法论" },
      { id: "l3", source: "Draft B", target: "Source 1", targetPage: 2, label: "历史脉络引证 Context" },
      { id: "l4", source: "Draft B", target: "Source 3", label: "田野案例交叉核验" },
      { id: "l5", source: "Draft B", target: "Source 4", label: "反向例证 Counterexample" },
      { id: "l6", source: "Draft C", target: "Source 1", targetPage: 1, label: "原始文献摘录" },
      { id: "l7", source: "Draft C", target: "Source 2", targetPage: 2, label: "实验数据对照 Benchmark" },
      { id: "l8", source: "Draft D", target: "Source 2", targetPage: 1, label: "延伸讨论与后续问题" },
    ],
    view: { mode: "map", zoom: 1 },
    sideNote: "",
  };
  const denseArchive = Buffer.from(zipSync({
    "workspace.json": strToU8(JSON.stringify(denseProject)),
    "notes/a.md": strToU8("# Draft A\n\nPrimary argument.\n"),
    "notes/b.md": strToU8("# Draft B\n\nSecondary analysis.\n"),
    "notes/c.md": strToU8("# Draft C\n\nEmpirical notes.\n"),
    "notes/d.md": strToU8("# Draft D\n\nFurther discussion.\n"),
    "notes/s3.md": strToU8("# Source 3\n\nMethod notes.\n"),
    "notes/s4.md": strToU8("# Source 4\n\nCounterexample.\n"),
    "sources/s1.pdf": pdf,
    "sources/s2.pdf": pdf,
  }));

  async function waitLinkLabelsReady() {
    await page.waitForFunction(() => document.querySelector(".map-link-labels")?.dataset.labelsReady === "true");
    await settleAnimations(page.locator(".map-link-labels"));
  }

  async function measureLabelOverlaps() {
    return page.evaluate(() => {
      const board = document.querySelector(".map-board").getBoundingClientRect();
      const labels = [...document.querySelectorAll(".line-label")].map(el => {
        const r = el.getBoundingClientRect();
        return { id: el.dataset.linkId, pinned: el.dataset.pinned === "true", left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
      });
      const overlaps = [];
      for (let i = 0; i < labels.length; i++) {
        for (let j = i + 1; j < labels.length; j++) {
          const a = labels[i], b = labels[j];
          const ox = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
          const oy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
          if (ox * oy > 0) overlaps.push({ a: a.id, b: b.id, ox, oy, area: ox * oy });
        }
      }
      const outOfBoard = labels.filter(l => l.left < board.left - 1 || l.right > board.right + 1 || l.top < board.top - 1 || l.bottom > board.bottom + 1);
      return { count: labels.length, labels, overlaps, outOfBoard };
    });
  }

  function linkCurve(sourcePos, targetPos, zoom = 1) {
    const delta = (targetPos.x - sourcePos.x) * zoom;
    const vertical = Math.abs(delta) < 250;
    const direction = delta < 0 ? -1 : 1;
    const sx = sourcePos.x * zoom + (vertical || direction > 0 ? 240 : 0);
    const tx = targetPos.x * zoom + (vertical || direction < 0 ? 240 : 0);
    const sy = sourcePos.y * zoom + 66;
    const ty = targetPos.y * zoom + 66;
    const bend = vertical ? 56 : Math.max(12, Math.abs(tx - sx) * 0.48) * direction;
    const endBend = vertical ? bend : -bend;
    return { p0: { x: sx, y: sy }, p1: { x: sx + bend, y: sy }, p2: { x: tx + endBend, y: ty }, p3: { x: tx, y: ty } };
  }

  function evalBezier(curve, t) {
    const u = 1 - t;
    return {
      x: u ** 3 * curve.p0.x + 3 * u ** 2 * t * curve.p1.x + 3 * u * t ** 2 * curve.p2.x + t ** 3 * curve.p3.x,
      y: u ** 3 * curve.p0.y + 3 * u ** 2 * t * curve.p1.y + 3 * u * t ** 2 * curve.p2.y + t ** 3 * curve.p3.y,
    };
  }

  function minCurveDistance(curve, point) {
    let best = Infinity;
    for (let step = 0; step <= 200; step++) {
      const t = 0.1 + (0.8 * step) / 200;
      const p = evalBezier(curve, t);
      best = Math.min(best, Math.hypot(p.x - point.x, p.y - point.y));
    }
    return best;
  }

  async function labelContrast(name) {
    const { clip, points } = await page.locator(".map-scroll").evaluate(scroll => {
      const box = scroll.getBoundingClientRect();
      const clip = { x: Math.floor(box.x), y: Math.floor(box.y), width: Math.ceil(box.right) - Math.floor(box.x), height: Math.ceil(box.bottom) - Math.floor(box.y) };
      const points = [];
      for (const textEl of scroll.querySelectorAll(".line-label-text")) {
        if (!textEl.checkVisibility({ opacityProperty: true })) continue;
        const rect = textEl.getBoundingClientRect();
        const start = Math.max(rect.left, box.left) + 2;
        const end = Math.min(rect.right, box.right) - 2;
        const midY = rect.top + rect.height / 2;
        if (start >= end || midY <= box.top + 2 || midY >= box.bottom - 2) continue;
        const color = getComputedStyle(textEl).color.match(/\d+/g).map(Number);
        let opacity = 1;
        for (let cur = textEl; cur && cur !== scroll; cur = cur.parentElement) {
          opacity *= parseFloat(getComputedStyle(cur).opacity || "1");
        }
        for (const fraction of [0.25, 0.5, 0.75]) {
          points.push({ x: Math.floor(start + (end - start) * fraction) - clip.x, y: Math.floor(midY) - clip.y, color, opacity, label: textEl.textContent.trim() });
        }
      }
      return { clip, points };
    });
    const backdrop = await page.screenshot({ clip, scale: "css", style: ".line-label-text { color: transparent !important; }" });
    const { data, info } = await sharp(backdrop).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const rendered = points.map(({ x, y, color, opacity, label }) => {
      const offset = (y * info.width + x) * info.channels;
      const bg = [...data.subarray(offset, offset + 3)];
      const fg = color.map((ch, idx) => Math.round(ch * opacity + bg[idx] * (1 - opacity)));
      return { label, ratio: contrastRatio(fg, bg) };
    });
    assert.ok(rendered.length >= 12, `${name}: insufficient link label contrast samples (${rendered.length})`);
    assert.deepEqual(rendered.filter(({ ratio }) => !(ratio >= 4.5)), [], `${name}: link label rendered contrast below 4.5:1`);
    report.contrast.push({ name, renderedSamples: rendered.length, renderedMinimum: Math.min(...rendered.map(s => s.ratio)) });
  }

  await check("dense crossing link labels auto-avoid overlaps and highlight curves on hover", async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    await upload(denseArchive, "dense-links.zip");
    await page.waitForFunction(() => document.querySelectorAll(".line-label").length === 8);
    await waitLinkLabelsReady();

    const layoutCheck = await measureLabelOverlaps();
    assert.equal(layoutCheck.count, 8);
    assert.deepEqual(layoutCheck.overlaps, [], `dense crossing link labels must not overlap: ${JSON.stringify(layoutCheck.overlaps)}`);
    assert.deepEqual(layoutCheck.outOfBoard, [], `link labels must stay inside board: ${JSON.stringify(layoutCheck.outOfBoard)}`);

    // Hover highlights belonging curve with anchor bead
    const firstLabel = page.locator('.line-label[data-link-id="l1"]');
    await firstLabel.hover();
    assert.equal(await page.locator(".map-lines .reference-line.active-link").count(), 1);
    assert.equal(await page.locator(".map-lines .reference-line.active-link .line-anchor-bead").count(), 1);

    // Single click without drag must not dirty workspace or pan canvas
    const statusBeforeClick = await page.locator(".save-status").innerText();
    await firstLabel.click();
    assert.equal(await page.locator(".save-status").innerText(), statusBeforeClick, "clicking a link label without moving must not mark workspace dirty");
    assert.equal(await firstLabel.getAttribute("data-pinned"), null, "clicking a link label without moving must not pin it");

    await page.mouse.move(0, 0);
    await firstLabel.blur();
    assert.equal(await page.locator(".map-lines .reference-line.active-link").count(), 0);

    // 60% zoom must keep all 8 dense crossing labels inside non-negative board bounds with zero overlap
    const zoomOut = page.getByRole("button", { name: "缩小图间距", exact: true });
    const zoomIn = page.getByRole("button", { name: "放大图间距", exact: true });
    await zoomOut.click();
    await zoomOut.click();
    assert.equal(await page.locator(".map-footer output").innerText(), "60%");
    await waitLinkLabelsReady();
    const zoom60Check = await measureLabelOverlaps();
    assert.deepEqual(zoom60Check.overlaps, [], `dense labels at 60% zoom must not overlap: ${JSON.stringify(zoom60Check.overlaps)}`);
    assert.deepEqual(zoom60Check.outOfBoard, [], `dense labels at 60% zoom must stay inside non-negative board bounds: ${JSON.stringify(zoom60Check.outOfBoard)}`);
    await zoomIn.click();
    await zoomIn.click();
    assert.equal(await page.locator(".map-footer output").innerText(), "100%");
    await waitLinkLabelsReady();

    await shot("dense-link-labels-light");
  });

  await check("dragging a link label tracks its Bezier curve with zero selection and live neighbor avoidance", async () => {
    const label = page.locator('.line-label[data-link-id="l1"]');
    const beforeBox = await label.boundingBox();
    const boardBox = await page.locator(".map-board").boundingBox();
    const curve = linkCurve(denseProject.nodes[0].position, denseProject.nodes[5].position, 1);
    const startCenter = { x: beforeBox.x + beforeBox.width / 2, y: beforeBox.y + beforeBox.height / 2 };
    const startBoardX = startCenter.x - boardBox.x;
    const targetT = startBoardX < (curve.p0.x + curve.p3.x) / 2 ? 0.78 : 0.22;
    const targetBoard = evalBezier(curve, targetT);
    const midBoard = evalBezier(curve, (targetT + 0.5) / 2);

    await page.mouse.move(startCenter.x, startCenter.y);
    await page.mouse.down();
    await page.mouse.move(boardBox.x + midBoard.x, boardBox.y + midBoard.y, { steps: 6 });
    await settleAnimations(label);

    const midDrag = await label.evaluate(el => {
      const chip = el.querySelector(".line-label-chip");
      const chipTransform = getComputedStyle(chip).transform;
      const matrix = new DOMMatrixReadOnly(chipTransform === "none" ? undefined : chipTransform);
      return {
        draggingAttr: el.hasAttribute("data-dragging"),
        labelDuration: getComputedStyle(el).transitionDuration,
        chipScaleX: matrix.a,
        shellUserSelect: getComputedStyle(document.querySelector(".app-shell")).userSelect,
        selection: getSelection().toString(),
        anchorBeads: document.querySelectorAll(".map-lines .active-link .line-anchor-bead").length,
      };
    });
    assert.equal(midDrag.draggingAttr, true, "dragged link label must have data-dragging");
    assert.equal(midDrag.labelDuration, "0s", "dragged link label must track with 0s transition");
    assert.ok(midDrag.chipScaleX > 1.03, `dragged chip should lift visually: ${JSON.stringify(midDrag)}`);
    assert.equal(midDrag.shellUserSelect, "none", "dragging link label must suppress text selection");
    assert.equal(midDrag.selection, "", "no text should be selected while dragging link label");
    assert.equal(midDrag.anchorBeads, 1, "active anchor bead must appear on dragged curve");

    await page.mouse.move(boardBox.x + targetBoard.x, boardBox.y + targetBoard.y, { steps: 8 });
    await page.waitForTimeout(70);
    await page.mouse.up();
    await waitLinkLabelsReady();

    assert.equal(await page.locator("[data-dragging]").count(), 0);
    assert.equal(await label.getAttribute("data-pinned"), "true");
    const afterBox = await label.boundingBox();
    const afterBoardBox = await page.locator(".map-board").boundingBox();
    const afterCenter = { x: afterBox.x + afterBox.width / 2, y: afterBox.y + afterBox.height / 2 };
    assert.ok(Math.hypot(afterCenter.x - startCenter.x, afterCenter.y - startCenter.y) > 25, "dragged link label should move along curve");
    const dist = minCurveDistance(curve, { x: afterCenter.x - afterBoardBox.x, y: afterCenter.y - afterBoardBox.y });
    assert.ok(dist <= 2.5, `dragged link label center must lie on its Bezier curve (distance=${dist.toFixed(2)}px)`);

    const postDragLayout = await measureLabelOverlaps();
    assert.deepEqual(postDragLayout.overlaps, [], `neighbor labels must avoid dragged label with zero overlap: ${JSON.stringify(postDragLayout.overlaps)}`);
  });

  await check("link label manual position persists across ZIP roundtrip and resets via double-click and keyboard", async () => {
    const l1 = page.locator('.line-label[data-link-id="l1"]');
    const beforeExportBox = await l1.boundingBox();
    const beforeExportBoard = await page.locator(".map-board").boundingBox();
    const expectedRel = {
      x: beforeExportBox.x + beforeExportBox.width / 2 - beforeExportBoard.x,
      y: beforeExportBox.y + beforeExportBox.height / 2 - beforeExportBoard.y,
    };

    const pending = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出工程", exact: true }).click();
    const archiveBytes = await readFile(await (await pending).path());
    const entries = unzipSync(archiveBytes);
    const saved = JSON.parse(strFromU8(entries["workspace.json"]));
    const savedL1 = saved.links.find(item => item.id === "l1");
    assert.equal(typeof savedL1.labelPosition, "number");
    assert.ok(savedL1.labelPosition >= 0.1 && savedL1.labelPosition <= 0.9, `persisted labelPosition out of bounds: ${savedL1.labelPosition}`);
    for (const other of saved.links.filter(item => item.id !== "l1")) {
      assert.equal(Object.hasOwn(other, "labelPosition"), false, `unmoved auto link ${other.id} should omit labelPosition`);
    }

    await upload(archiveBytes, "dense-links-roundtrip.zip");
    await page.waitForFunction(() => document.querySelectorAll(".line-label").length === 8);
    await waitLinkLabelsReady();

    assert.equal(await l1.getAttribute("data-pinned"), "true");
    const reopenedBox = await l1.boundingBox();
    const reopenedBoard = await page.locator(".map-board").boundingBox();
    const reopenedRel = {
      x: reopenedBox.x + reopenedBox.width / 2 - reopenedBoard.x,
      y: reopenedBox.y + reopenedBox.height / 2 - reopenedBoard.y,
    };
    assert.ok(Math.hypot(reopenedRel.x - expectedRel.x, reopenedRel.y - expectedRel.y) <= 2.5, `reopened label shifted: ${JSON.stringify({ expectedRel, reopenedRel })}`);
    assert.deepEqual((await measureLabelOverlaps()).overlaps, [], "reopened dense labels must not overlap");

    // Keyboard stepping & Enter reset on l2
    const l2 = page.locator('.line-label[data-link-id="l2"]');
    const l2Before = await l2.boundingBox();
    await l2.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await waitLinkLabelsReady();
    assert.equal(await l2.getAttribute("data-pinned"), "true");
    const l2Moved = await l2.boundingBox();
    assert.ok(Math.hypot(l2Moved.x - l2Before.x, l2Moved.y - l2Before.y) > 8, "keyboard ArrowRight must move link label along curve");
    assert.deepEqual((await measureLabelOverlaps()).overlaps, [], "keyboard-moved label must keep zero overlap");
    await l2.press("Enter");
    await waitLinkLabelsReady();
    assert.equal(await l2.getAttribute("data-pinned"), null, "Enter must clear manual pin on link label");

    // Double-click reset on l1
    await l1.dblclick();
    await waitLinkLabelsReady();
    assert.equal(await l1.getAttribute("data-pinned"), null, "double-click must clear manual pin on link label");
    assert.deepEqual((await measureLabelOverlaps()).overlaps, [], "reset labels must keep zero overlap");
  });

  await check("dense link labels satisfy 6x typography, 4.5:1 contrast, zero overflow and reduced motion across themes", async () => {
    const toggle = page.getByRole("button", { name: "切换深浅外观", exact: true });
    for (const theme of ["light", "dark"]) {
      if (theme === "dark") await toggle.click();
      for (const enlarged of [false, true]) {
        await page.evaluate(isEnlarged => { document.documentElement.style.fontSize = isEnlarged ? "32px" : ""; }, enlarged);
        await page.waitForTimeout(120);
        await waitLinkLabelsReady();
        const tag = `dense-labels-${theme}${enlarged ? "-text200" : ""}`;
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${tag}: horizontal page overflow`);
        await typography(tag, enlarged);
        await labelContrast(tag);
        const overlapCheck = await measureLabelOverlaps();
        assert.deepEqual(overlapCheck.overlaps, [], `${tag}: dense labels overlap ${JSON.stringify(overlapCheck.overlaps)}`);
        if (theme === "dark" && !enlarged) await shot("dense-link-labels-dark");
      }
      await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    }

    // High-contrast and reduced-transparency degradation: solid border, zero backdrop blur, zero glass shadow across hover/focus/rest
    const a11yCdp = await context.newCDPSession(page);
    for (const feature of [
      { name: "prefers-contrast", value: "more" },
      { name: "prefers-reduced-transparency", value: "reduce" },
    ]) {
      await a11yCdp.send("Emulation.setEmulatedMedia", { features: [feature] });
      const hoveredLabel = page.locator('.line-label[data-link-id="l1"]');
      await hoveredLabel.hover();
      await settleAnimations(page.locator(".map-link-labels"));
      const styles = await page.evaluate(() => {
        const probe = document.createElement("span");
        probe.style.borderTop = "1px solid var(--focus)";
        probe.style.borderBottom = "1px solid var(--muted)";
        document.querySelector(".app-shell").append(probe);
        const expectedFocus = getComputedStyle(probe).borderTopColor;
        const expectedMuted = getComputedStyle(probe).borderBottomColor;
        probe.remove();
        const inspect = selector => {
          const chip = document.querySelector(`${selector} .line-label-chip`);
          const cs = getComputedStyle(chip);
          return {
            backdropFilter: cs.backdropFilter,
            boxShadow: cs.boxShadow,
            borderTopColor: cs.borderTopColor,
          };
        };
        return {
          expectedFocus,
          expectedMuted,
          hovered: inspect('.line-label[data-link-id="l1"]'),
          resting: inspect('.line-label[data-link-id="l3"]'),
        };
      });
      assert.equal(styles.hovered.backdropFilter, "none", `${feature.name}: hovered chip must disable backdrop-filter`);
      assert.equal(styles.hovered.boxShadow, "none", `${feature.name}: hovered chip must disable glass shadow`);
      assert.equal(styles.hovered.borderTopColor, styles.expectedFocus, `${feature.name}: hovered chip must use solid --focus border`);
      assert.equal(styles.resting.backdropFilter, "none", `${feature.name}: resting chip must disable backdrop-filter`);
      assert.equal(styles.resting.boxShadow, "none", `${feature.name}: resting chip must disable glass shadow`);
      assert.equal(styles.resting.borderTopColor, styles.expectedMuted, `${feature.name}: resting chip must use solid --muted border`);
      const hBox = await hoveredLabel.boundingBox();
      await page.mouse.move(hBox.x + hBox.width / 2, hBox.y + hBox.height / 2);
      await page.mouse.down();
      await settleAnimations(hoveredLabel);
      const dragStyles = await hoveredLabel.locator(".line-label-chip").evaluate(chip => {
        const cs = getComputedStyle(chip);
        return { backdropFilter: cs.backdropFilter, boxShadow: cs.boxShadow, borderTopColor: cs.borderTopColor };
      });
      await page.mouse.up();
      assert.equal(dragStyles.backdropFilter, "none", `${feature.name}: dragging chip must disable backdrop-filter`);
      assert.equal(dragStyles.boxShadow, "none", `${feature.name}: dragging chip must disable glass shadow`);
      assert.equal(dragStyles.borderTopColor, styles.expectedFocus, `${feature.name}: dragging chip must use solid --focus border`);
      await hoveredLabel.blur();
      await page.mouse.move(0, 0);
    }
    await a11yCdp.send("Emulation.setEmulatedMedia", { features: [] });
    await a11yCdp.detach();

    // Reduced motion: 0s transitions, zero chip scale bounce during drag, still 1:1 draggable
    const rmCdp = await context.newCDPSession(page);
    await rmCdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    const l1 = page.locator('.line-label[data-link-id="l1"]');
    const box = await l1.boundingBox();
    const rmBoard = await page.locator(".map-board").boundingBox();
    const rmCurve = linkCurve(denseProject.nodes[0].position, denseProject.nodes[5].position, 1);
    const startX = box.x + box.width / 2, startY = box.y + box.height / 2;
    const rmTarget = evalBezier(rmCurve, startX - rmBoard.x < (rmCurve.p0.x + rmCurve.p3.x) / 2 ? 0.78 : 0.22);
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(rmBoard.x + rmTarget.x, rmBoard.y + rmTarget.y, { steps: 4 });
    const reducedDrag = await l1.evaluate(el => ({
      labelDuration: getComputedStyle(el).transitionDuration,
      chipDuration: getComputedStyle(el.querySelector(".line-label-chip")).transitionDuration,
      chipTransform: getComputedStyle(el.querySelector(".line-label-chip")).transform,
    }));
    await page.mouse.up();
    assert.equal(reducedDrag.labelDuration, "0s");
    assert.equal(reducedDrag.chipDuration, "0s");
    assert.equal(reducedDrag.chipTransform, "none", "reduced motion must disable chip lift scale");
    assert.equal(await l1.getAttribute("data-pinned"), "true", "reduced motion must still allow 1:1 drag positioning");
    await rmCdp.send("Emulation.setEmulatedMedia", { features: [] });
    await rmCdp.detach();
    await toggle.click();
  });

  await check("annotation replies auto-fold, respect dismissed drawer memory, roundtrip ZIP, omit empty replies and retain layout and contrast", async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });

    const replyProject = {
      format: "zhijian",
      version: 2,
      title: "Annotation reply regression",
      nodes: [
        {
          ...node("Reply note", "markdown", "notes/reply.md", 40, 50),
          annotations: [
            { id: "a1", quote: "First observation", body: "请补充实验参数。", collapsed: false, createdAt: "2026-12-10T01:00:00.000Z" },
            { id: "a2", quote: "Second observation", body: "核对第二段表述。", collapsed: false, createdAt: "2026-12-10T01:05:00.000Z" },
          ],
        },
        {
          ...node("Reply PDF", "pdf", "sources/reply.pdf", 360, 180),
          page: 2,
          annotations: [
            { id: "p1", quote: "SYNTHETIC SECOND PAGE", body: "确认第二页参数。", page: 2, collapsed: false, createdAt: "2026-12-10T01:10:00.000Z" },
          ],
        },
        {
          ...node("Collapsed note", "markdown", "notes/collapsed.md", 40, 320),
          annotations: [
            { id: "c1", body: "已折叠历史批注。", collapsed: true, createdAt: "2026-12-10T01:15:00.000Z" },
          ],
        },
      ],
      links: [],
      view: { mode: "map", zoom: 1 },
      sideNote: "",
    };
    const replyArchive = Buffer.from(zipSync({
      "workspace.json": strToU8(JSON.stringify(replyProject)),
      "notes/reply.md": strToU8("# Reply note\n\nFirst observation and Second observation.\n"),
      "notes/collapsed.md": strToU8("# Collapsed note\n\nFolded annotation only.\n"),
      "sources/reply.pdf": pdf,
    }));

    // Auto-expand on open when initial node has open unreplied annotations
    await upload(replyArchive, "annotation-replies.zip");
    await page.waitForFunction(() => document.querySelector('input[aria-label="工程名称"]')?.value === "Annotation reply regression");
    await drawer().locator(".annotations-scroll").waitFor({ state: "visible" });
    await settleAnimations(drawer());
    assert.equal(await drawerToggle().getAttribute("aria-expanded"), "true");
    assert.equal((await drawerToggle().innerText()).trim(), "批注 · 2");

    // Manual fold persists within the session across re-select and node switches
    await drawerToggle().click();
    await drawer().locator(".annotations-scroll").waitFor({ state: "hidden" });
    await settleAnimations(drawer());
    assert.equal(await drawerToggle().getAttribute("aria-expanded"), "false");
    await fileSelect("Reply note");
    assert.equal(await drawerToggle().getAttribute("aria-expanded"), "false");
    await fileSelect("Collapsed note");
    assert.equal(await drawerToggle().getAttribute("aria-expanded"), "false");
    await fileSelect("Reply note");
    assert.equal(await drawerToggle().getAttribute("aria-expanded"), "false");

    // Un-dismissed PDF node with open unreplied annotation auto-expands, then reply auto-folds
    await fileSelect("Reply PDF");
    await pdfReady(2);
    await drawer().locator(".annotations-scroll").waitFor({ state: "visible" });
    await settleAnimations(drawer());
    assert.equal(await drawerToggle().getAttribute("aria-expanded"), "true");
    const pdfCard = annotationCards().first();
    await pdfCard.getByLabel("批注回应").fill("已核对 PDF 第二页参数。");
    await pdfCard.getByRole("button", { name: "回应并折叠", exact: true }).click();
    await pdfCard.getByLabel("批注正文").waitFor({ state: "hidden" });
    await settleAnimations(pdfCard);
    assert.equal(await pdfCard.getAttribute("data-replied"), "true");
    assert.equal(await pdfCard.locator(".annotation-replied-chip").innerText(), "已回应");
    assert.equal((await drawerToggle().innerText()).trim(), "批注 · 1 · 已回应 1");

    // Reply in Markdown drawer (button submit + Cmd/Ctrl+Enter second reply + focus return)
    await fileSelect("Reply note");
    await drawerToggle().click();
    await drawer().locator(".annotations-scroll").waitFor({ state: "visible" });
    await settleAnimations(drawer());
    const card1 = annotationCards().first();
    const replySubmit = card1.getByRole("button", { name: "回应并折叠", exact: true });
    assert.equal(await replySubmit.isDisabled(), true);
    assert.equal(await replySubmit.getAttribute("title"), "回应并折叠（Cmd/Ctrl + Enter）");
    await card1.getByLabel("批注回应").fill("   \n  ");
    assert.equal(await replySubmit.isDisabled(), true);
    await card1.getByLabel("批注回应").fill("已补充激光功率与失谐参数。");
    assert.equal(await replySubmit.isDisabled(), false);
    await replySubmit.click();
    await card1.getByLabel("批注正文").waitFor({ state: "hidden" });
    await settleAnimations(card1);
    assert.equal(await card1.locator(".annotation-card-toggle").getAttribute("aria-expanded"), "false");
    assert.equal(await card1.getAttribute("data-replied"), "true");
    assert.equal(await card1.locator(".annotation-replied-chip").innerText(), "已回应");
    assert.equal((await drawerToggle().innerText()).trim(), "批注 · 2 · 已回应 1");
    assert.equal(await card1.locator(".annotation-card-toggle").evaluate(el => document.activeElement === el), true);

    await card1.locator(".annotation-card-toggle").click();
    await card1.getByLabel("批注正文").waitFor({ state: "visible" });
    await settleAnimations(card1);
    assert.equal(await card1.locator(".annotation-reply-body").innerText(), "已补充激光功率与失谐参数。");
    await card1.getByLabel("批注回应").fill("二次复核无误。");
    await card1.getByLabel("批注回应").press("ControlOrMeta+Enter");
    await card1.getByLabel("批注正文").waitFor({ state: "hidden" });
    await settleAnimations(card1);
    assert.equal(await card1.locator(".annotation-replied-chip").innerText(), "已回应 · 2");
    assert.equal((await drawerToggle().innerText()).trim(), "批注 · 2 · 已回应 1");

    // Reply in linear view auto-folds and updates heading
    await page.getByRole("button", { name: "线性", exact: true }).click();
    const replyArticle = page.locator(".linear-article").filter({ has: page.getByRole("heading", { name: "Reply note", exact: true }) });
    const articleSection = replyArticle.locator(".article-annotations");
    await articleSection.locator(".annotations-toggle").waitFor({ state: "visible" });
    await settleAnimations(articleSection);
    assert.equal((await articleSection.locator(".annotations-toggle").innerText()).trim(), "批注 · 2 · 已回应 1");
    await articleSection.locator(".annotations-toggle").click();
    const articleCard2 = articleSection.locator(".annotation-card").nth(1);
    await articleCard2.getByLabel("批注回应").waitFor({ state: "visible" });
    await settleAnimations(articleSection);
    await articleCard2.getByLabel("批注回应").fill("线性视图回应第二条。");
    await articleCard2.getByRole("button", { name: "回应并折叠", exact: true }).click();
    await articleCard2.locator(".annotation-body").waitFor({ state: "hidden" });
    await settleAnimations(articleCard2);
    assert.equal(await articleCard2.getAttribute("data-replied"), "true");
    assert.equal(await articleCard2.locator(".annotation-replied-chip").innerText(), "已回应");
    assert.equal((await articleSection.locator(".annotations-toggle").innerText()).trim(), "批注 · 2 · 已回应 2");
    await page.getByRole("button", { name: "Map", exact: true }).click();

    // Responsive layout and light/dark rendered contrast with replied annotations at 100% and 200% text
    const themeToggle = page.getByRole("button", { name: "切换深浅外观", exact: true });
    for (const theme of ["light", "dark"]) {
      await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
      await page.setViewportSize({ width: 1440, height: 900 });
      if (theme === "dark") await themeToggle.click();
      for (const target of ["Reply note", "Reply PDF"]) {
        await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
        await page.setViewportSize({ width: 1440, height: 900 });
        await fileSelect(target);
        if (target === "Reply PDF") await pdfReady(2);
        if (await drawerToggle().getAttribute("aria-expanded") !== "true") {
          await drawerToggle().click();
          await drawer().locator(".annotations-scroll").waitFor({ state: "visible" });
          await settleAnimations(drawer());
        }
        const firstToggle = annotationCards().first().locator(".annotation-card-toggle");
        if (await firstToggle.getAttribute("aria-expanded") !== "true") {
          await firstToggle.click();
          await annotationCards().first().getByLabel("批注正文").waitFor({ state: "visible" });
          await settleAnimations(annotationCards().first());
        }
        for (const width of [1440, 1024, 961, 390]) {
          await page.setViewportSize({ width, height: 900 });
          for (const enlarged of [false, true]) {
            await page.evaluate(isEnlarged => { document.documentElement.style.fontSize = isEnlarged ? "32px" : ""; }, enlarged);
            await page.waitForTimeout(60);
            await drawer().locator(".annotations-scroll").evaluate(el => { el.scrollTop = 0; });
            const label = `replies-${theme}-${target === "Reply PDF" ? "pdf" : "md"}-${width}${enlarged ? "-text200" : ""}`;
            await annotationLayout(label, true, enlarged, 50);
            await annotationContrast(label);
            if (width === 390 && enlarged) await shot(label);
          }
        }
        await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
        await page.setViewportSize({ width: 1440, height: 900 });
        await firstToggle.click();
        await annotationCards().first().getByLabel("批注正文").waitFor({ state: "hidden" });
        await settleAnimations(annotationCards().first());
      }
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    await page.setViewportSize({ width: 1440, height: 900 });
    await themeToggle.click();

    // ZIP export and reopen roundtrip preserves replies and collapsed state
    const exportPending = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出工程", exact: true }).click();
    const repliedArchive = await readFile(await (await exportPending).path());
    const exportedManifest = JSON.parse(strFromU8(unzipSync(repliedArchive)["workspace.json"]));
    const savedNote = exportedManifest.nodes.find(n => n.id === "Reply note");
    const savedPdf = exportedManifest.nodes.find(n => n.id === "Reply PDF");
    const savedCollapsed = exportedManifest.nodes.find(n => n.id === "Collapsed note");
    assert.equal(savedNote.annotations[0].collapsed, true);
    assert.deepEqual(savedNote.annotations[0].replies.map(r => r.body), ["已补充激光功率与失谐参数。", "二次复核无误。"]);
    assert.ok(savedNote.annotations[0].replies.every(r => r.id && new Date(r.createdAt).toISOString() === r.createdAt));
    assert.equal(savedNote.annotations[1].collapsed, true);
    assert.deepEqual(savedNote.annotations[1].replies.map(r => r.body), ["线性视图回应第二条。"]);
    assert.equal(savedPdf.annotations[0].collapsed, true);
    assert.deepEqual(savedPdf.annotations[0].replies.map(r => r.body), ["已核对 PDF 第二页参数。"]);
    assert.equal(Object.hasOwn(savedCollapsed.annotations[0], "replies"), false);

    // Reopen exported ZIP: all annotations are collapsed/replied so drawer starts closed
    await upload(repliedArchive, "replied-roundtrip.zip");
    await page.waitForFunction(() => document.querySelector('input[aria-label="节点标题"]')?.value === "Reply note");
    assert.equal(await drawerToggle().getAttribute("aria-expanded"), "false");
    assert.equal((await drawerToggle().innerText()).trim(), "批注 · 2 · 已回应 2");
    await drawerToggle().click();
    await drawer().locator(".annotations-scroll").waitFor({ state: "visible" });
    await settleAnimations(drawer());
    const reopenedCard1 = annotationCards().first();
    assert.equal(await reopenedCard1.locator(".annotation-replied-chip").innerText(), "已回应 · 2");
    await reopenedCard1.locator(".annotation-card-toggle").click();
    await reopenedCard1.getByLabel("批注正文").waitFor({ state: "visible" });
    await settleAnimations(reopenedCard1);
    assert.deepEqual(await reopenedCard1.locator(".annotation-reply-body").allInnerTexts(), ["已补充激光功率与失谐参数。", "二次复核无误。"]);

    // Delete all replies on card 1 and verify replies key is omitted on export
    await reopenedCard1.getByRole("button", { name: "删除第 2 条回应", exact: true }).click();
    assert.equal(await reopenedCard1.locator(".annotation-replied-chip").innerText(), "已回应");
    await reopenedCard1.getByRole("button", { name: "删除第 1 条回应", exact: true }).click();
    assert.equal(await reopenedCard1.getAttribute("data-replied"), null);
    assert.equal(await reopenedCard1.locator(".annotation-replies").count(), 0);
    assert.equal((await drawerToggle().innerText()).trim(), "批注 · 2 · 已回应 1");

    const afterDeletePending = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出工程", exact: true }).click();
    const afterDeleteManifest = JSON.parse(strFromU8(unzipSync(await readFile(await (await afterDeletePending).path()))["workspace.json"]));
    const updatedNote = afterDeleteManifest.nodes.find(n => n.id === "Reply note");
    assert.equal(Object.hasOwn(updatedNote.annotations[0], "replies"), false);
    assert.deepEqual(updatedNote.annotations[1].replies.map(r => r.body), ["线性视图回应第二条。"]);
  });
  assert.deepEqual(report.pageErrors, [], "browser runtime errors");
  assert.deepEqual(report.consoleErrors, [], "browser console errors");
  assert.deepEqual(report.failedRequests, [], "failed browser requests");
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  report.failure = error.stack;
  if (page) await shot("failure").catch(() => {});
  console.error(JSON.stringify(report, null, 2));
  process.exitCode = 1;
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
