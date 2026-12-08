/** Generate the macOS app icon from the same connected-square mark as the web UI.
 * Run on macOS before packaging. Output: desktop/icon.png and desktop/icon.icns.
 * Fails if iconutil rejects the iconset or the ICNS header is invalid; never
 * substitutes a generic icon. A 1024 × 1024 PNG and complete ICNS are the checks.
 */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

if (process.platform !== "darwin") {
  throw new Error("macOS icon generation requires /usr/bin/iconutil. Run the desktop build on a Mac.");
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "desktop", "icon.svg");
const output = path.join(root, "desktop", "icon.icns");
const temporaryDirectory = await mkdtemp(path.join(tmpdir(), "zhijian-icon-"));
const iconsetPath = path.join(temporaryDirectory, "Zhijian.iconset");
await mkdir(iconsetPath);

try {
  await Promise.all([16, 32, 128, 256, 512].flatMap(size => [1, 2].map(async scale => {
    const suffix = scale === 2 ? "@2x" : "";
    await sharp(source).resize(size * scale, size * scale).png().toFile(
      path.join(iconsetPath, `icon_${size}x${size}${suffix}.png`),
    );
  })));
  const previewPath = path.join(root, "desktop", "icon.png");
  await sharp(source).resize(1024, 1024).png().toFile(previewPath);
  const preview = await sharp(previewPath).metadata();
  if (preview.width !== 1024 || preview.height !== 1024) throw new Error("Invalid icon preview dimensions.");
  execFileSync("/usr/bin/iconutil", ["-c", "icns", iconsetPath, "-o", output], { stdio: "inherit" });
  const bytes = await readFile(output);
  if (bytes.toString("ascii", 0, 4) !== "icns" || bytes.readUInt32BE(4) !== bytes.length) {
    throw new Error("Generated ICNS failed its header check.");
  }
  console.log(`Prepared macOS icon: ${path.relative(root, output)}`);
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}
