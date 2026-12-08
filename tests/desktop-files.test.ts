import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createFolderStore, validatePaths, validateSnapshot } = require('../desktop/files.cjs');
const bytes = (value: string) => new TextEncoder().encode(value);
const payload = (extra: Array<{ path: string; data: Uint8Array }> = []) => [
  { path: 'workspace.json', data: bytes('{"format":"zhijian","version":2}') },
  { path: 'notes/开始.md', data: bytes('\ufeff# 开始\r\n\r\n[PDF](../refs/paper.pdf#page=2)\r\n') },
  { path: 'refs/paper.pdf', data: new Uint8Array([37, 80, 68, 70, 45, 0, 128, 255]) },
  ...extra,
];
async function temporary(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'zhijian-desktop-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('native project folder roundtrip preserves Markdown/PDF bytes and unrelated files', async (t) => {
  const root = await temporary(t);
  await fs.writeFile(path.join(root, 'unrelated.txt'), 'keep me');
  const store = createFolderStore();
  const grant = await store.authorize(7, root);
  assert.equal(grant.name, path.basename(root));
  assert.equal(await store.hasFiles(7, grant.token), true);
  await store.save(7, grant.token, payload([{ path: 'notes/second.md', data: bytes('# Second\n') }]));
  const reopened = await store.read(7, grant.token);
  for (const file of payload()) assert.deepEqual(reopened.find((item: { path: string }) => item.path === file.path)?.data, file.data);
  assert.equal(await fs.readFile(path.join(root, 'unrelated.txt'), 'utf8'), 'keep me');
  assert.equal((await fs.readdir(root)).some((name) => name.startsWith('.zhijian-')), false);
});

test('capability tokens are owner scoped and revocable', async (t) => {
  const root = await temporary(t);
  const store = createFolderStore();
  const grant = await store.authorize(10, root);
  await assert.rejects(store.read(11, grant.token), /授权无效/);
  await assert.rejects(store.save(11, grant.token, payload()), /授权无效/);
  await assert.rejects(store.save(10, root, payload()), /授权无效/);
  store.revokeOwner(10);
  await assert.rejects(store.read(10, grant.token), /授权无效/);
});

test('all relative paths are validated before any file is touched', async (t) => {
  const root = await temporary(t);
  await fs.writeFile(path.join(root, 'workspace.json'), 'old manifest');
  const store = createFolderStore();
  const grant = await store.authorize(1, root);
  for (const invalid of ['../escape.md', '/absolute.md', 'dir/../../escape.md', 'dir\\escape.md', './note.md', 'file.md/', 'NUL.txt', 'trailing.']) {
    await assert.rejects(store.save(1, grant.token, payload([{ path: invalid, data: bytes('bad') }])), /不安全/);
  }
  await assert.rejects(store.save(1, grant.token, [{ path: 'note.md', data: bytes('x') }]), /缺少 workspace.json/);
  assert.deepEqual(await fs.readdir(root), ['workspace.json']);
  assert.equal(await fs.readFile(path.join(root, 'workspace.json'), 'utf8'), 'old manifest');
});

test('snapshot rejects file, case, Unicode and directory-prefix collisions', () => {
  for (const paths of [
    ['A.md', 'a.md'], ['same.md', 'same.md'], ['é.md', 'e\u0301.md'],
    ['notes', 'notes/a.md'], ['Folder/a.md', 'folder/b.md'], ['nested/A/x.md', 'nested/a/y.md'],
  ]) assert.throws(() => validatePaths(paths), /冲突/);
  assert.doesNotThrow(() => validatePaths(['notes/a.md', 'notes/b.md', 'refs/paper.pdf']));
  assert.equal(validateSnapshot(payload()).at(-1).path, 'workspace.json');
});

test('existing case or file-directory collisions block the full save before writes', async (t) => {
  const root = await temporary(t);
  await fs.mkdir(path.join(root, 'Notes'));
  await fs.writeFile(path.join(root, 'workspace.json'), 'old');
  const store = createFolderStore();
  const grant = await store.authorize(1, root);
  await assert.rejects(store.save(1, grant.token, payload()), /大小写冲突/);
  assert.equal(await fs.readFile(path.join(root, 'workspace.json'), 'utf8'), 'old');
  assert.deepEqual((await fs.readdir(root)).sort(), ['Notes', 'workspace.json']);
});

test('symlink roots, nested directories and files never grant access outside a project', async (t) => {
  const parent = await temporary(t);
  const root = path.join(parent, 'project');
  const outside = path.join(parent, 'outside');
  await fs.mkdir(root);
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'secret.md'), 'untouched');
  await fs.symlink(root, path.join(parent, 'root-link'));
  const store = createFolderStore();
  await assert.rejects(store.authorize(1, path.join(parent, 'root-link')), /符号链接/);
  const grant = await store.authorize(1, root);
  await fs.symlink(outside, path.join(root, 'notes'));
  await assert.rejects(store.read(1, grant.token), /符号链接/);
  await assert.rejects(store.save(1, grant.token, payload()), /符号链接/);
  await fs.unlink(path.join(root, 'notes'));
  await fs.symlink(path.join(outside, 'secret.md'), path.join(root, 'workspace.json'));
  await assert.rejects(store.save(1, grant.token, payload()), /符号链接/);
  assert.equal(await fs.readFile(path.join(outside, 'secret.md'), 'utf8'), 'untouched');
  assert.deepEqual(await fs.readdir(root), ['workspace.json']);
});

test('replacing the selected directory with a different folder invalidates its token', async (t) => {
  const parent = await temporary(t);
  const root = path.join(parent, 'project');
  await fs.mkdir(root);
  const store = createFolderStore();
  const grant = await store.authorize(1, root);
  await fs.rename(root, path.join(parent, 'moved'));
  await fs.mkdir(root);
  await assert.rejects(store.read(1, grant.token), /已被移动或替换/);
  await assert.rejects(store.save(1, grant.token, payload()), /已被移动或替换/);
  assert.deepEqual(await fs.readdir(root), []);
});

test('save snapshots caller bytes and serializes overlapping requests', async (t) => {
  const root = await temporary(t);
  const store = createFolderStore();
  const grant = await store.authorize(1, root);
  const original = bytes('first');
  const pending = store.save(1, grant.token, [{ path: 'workspace.json', data: original }]);
  original.fill(0);
  await pending;
  assert.equal(await fs.readFile(path.join(root, 'workspace.json'), 'utf8'), 'first');
  const first = store.save(1, grant.token, [{ path: 'workspace.json', data: bytes('second') }]);
  const second = store.save(1, grant.token, [{ path: 'workspace.json', data: bytes('third') }]);
  await Promise.all([first, second]);
  assert.equal(await fs.readFile(path.join(root, 'workspace.json'), 'utf8'), 'third');
});

test('atomic replace does not overwrite an external hardlink target', async (t) => {
  const parent = await temporary(t);
  const root = path.join(parent, 'project');
  await fs.mkdir(root);
  const external = path.join(parent, 'original');
  await fs.writeFile(external, 'preserve external inode');
  await fs.link(external, path.join(root, 'workspace.json'));
  const store = createFolderStore();
  const grant = await store.authorize(1, root);
  await store.save(1, grant.token, [{ path: 'workspace.json', data: bytes('new manifest') }]);
  assert.equal(await fs.readFile(external, 'utf8'), 'preserve external inode');
  assert.equal(await fs.readFile(path.join(root, 'workspace.json'), 'utf8'), 'new manifest');
});

test('a failed content rename preserves the old file and manifest and cleans temporary bytes', async (t) => {
  const root = await temporary(t);
  await fs.mkdir(path.join(root, 'notes'));
  await fs.writeFile(path.join(root, 'notes/开始.md'), 'old note');
  await fs.writeFile(path.join(root, 'workspace.json'), 'old manifest');
  const store = createFolderStore();
  const grant = await store.authorize(1, root);
  const nativeFs = require('node:fs/promises');
  const originalRename = nativeFs.rename;
  const canonicalRoot = await fs.realpath(root);
  nativeFs.rename = async (from: string, to: string) => {
    if (to === path.join(canonicalRoot, 'notes/开始.md')) throw new Error('Simulated storage failure');
    return originalRename(from, to);
  };
  try {
    await assert.rejects(store.save(1, grant.token, payload()), /Simulated storage failure/);
  } finally { nativeFs.rename = originalRename; }
  assert.equal(await fs.readFile(path.join(root, 'notes/开始.md'), 'utf8'), 'old note');
  assert.equal(await fs.readFile(path.join(root, 'workspace.json'), 'utf8'), 'old manifest');
  assert.deepEqual(await fs.readdir(path.join(root, 'notes')), ['开始.md']);
});

test('native archive save writes exactly selected ZIP and rejects symlink destinations', async (t) => {
  const root = await temporary(t);
  const store = createFolderStore();
  const zip = new Uint8Array([80, 75, 3, 4, 0, 128, 255]);
  await store.exportArchive(1, path.join(root, '工程.zip'), zip);
  assert.deepEqual(new Uint8Array(await fs.readFile(path.join(root, '工程.zip'))), zip);
  await fs.symlink(path.join(root, '工程.zip'), path.join(root, 'link.zip'));
  await assert.rejects(store.exportArchive(1, path.join(root, 'link.zip'), bytes('bad')), /符号链接/);
  assert.deepEqual(new Uint8Array(await fs.readFile(path.join(root, '工程.zip'))), zip);
  await assert.rejects(store.exportArchive(1, path.join(root, 'other.txt'), zip), /必须是 ZIP/);
});
