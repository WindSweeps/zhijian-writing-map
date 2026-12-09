import { cp, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// Bundle the viewer's own resources locally; PDFs never need a remote service.
const require = createRequire(import.meta.url);
const root = dirname(require.resolve('pdfjs-dist/package.json'));

async function copyIfChanged(source, destination) {
  try {
    const [srcStat, dstStat] = await Promise.all([stat(source), stat(destination)]);
    if (srcStat.size === dstStat.size) {
      const [srcBuf, dstBuf] = await Promise.all([readFile(source), readFile(destination)]);
      if (srcBuf.equals(dstBuf)) return;
    }
  } catch { /* destination does not exist yet */ }
  await mkdir(dirname(destination), { recursive: true });
  await cp(source, destination);
}

async function syncDirectory(sourceDir, targetDir) {
  await mkdir(targetDir, { recursive: true });
  const expected = new Set();
  const entries = await readdir(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    expected.add(entry.name);
    const srcPath = join(sourceDir, entry.name);
    const dstPath = join(targetDir, entry.name);
    if (entry.isDirectory()) await syncDirectory(srcPath, dstPath);
    else if (entry.isFile()) await copyIfChanged(srcPath, dstPath);
  }
  for (const entry of await readdir(targetDir, { withFileTypes: true })) {
    if (!expected.has(entry.name)) {
      await rm(join(targetDir, entry.name), { recursive: true, force: true });
    }
  }
}

await mkdir('public', { recursive: true });
await copyIfChanged(join(root, 'build/pdf.worker.min.mjs'), 'public/pdf.worker.min.mjs');
for (const entry of await readdir('public', { withFileTypes: true })) {
  if (entry.isFile() && /^pdf\.worker\.min \d+\.mjs$/.test(entry.name)) {
    await rm(join('public', entry.name), { force: true });
  }
}
for (const [source, target] of [['cmaps', 'pdf-cmaps'], ['standard_fonts', 'pdf-fonts'], ['wasm', 'pdf-wasm']]) {
  await syncDirectory(join(root, source), join('public', target));
}
