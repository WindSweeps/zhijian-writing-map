/** Native folder adapter for the existing portable workspace format.
 * The browser adapter cannot inspect symlinks or pin directory identity. This
 * adapter grants opaque, owner-scoped folder capabilities after a native picker.
 * Security and byte-roundtrip fixtures live in tests/desktop-files.test.ts.
 */
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const ignored = new Set(['.git', 'node_modules', '.next', '.DS_Store']);
const keyOf = (value) => value.normalize('NFC').toLocaleLowerCase('en-US');

function safeRelativePath(value) {
  if (typeof value !== 'string' || !value || value.startsWith('/') || /[\\\x00-\x1f\x7f:*?"<>|]/.test(value)) {
    throw new Error('工程文件路径不安全');
  }
  if (value.split('/').some((part) => !part || part === '.' || part === '..' || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw new Error(`工程文件路径不安全：${value}`);
  }
  return value;
}

function validatePaths(paths) {
  // Include every directory prefix: A/x and a/y collide on common Mac volumes,
  // even though the complete file paths are different.
  const names = new Map();
  for (const value of paths) {
    const parts = safeRelativePath(value).split('/');
    for (let count = 1; count <= parts.length; count++) {
      const original = parts.slice(0, count).join('/');
      const key = keyOf(original);
      const kind = count === parts.length ? 'file' : 'directory';
      const old = names.get(key);
      if (old && (old.original !== original || old.kind !== kind || kind === 'file')) {
        throw new Error(`工程路径重复、大小写或文件夹冲突：${old.original} / ${original}`);
      }
      names.set(key, { original, kind });
    }
  }
  return names;
}

function validateSnapshot(files) {
  if (!Array.isArray(files) || !files.length) throw new Error('工程文件列表为空');
  const snapshot = files.map((file) => {
    if (!file || typeof file !== 'object' || !(file.data instanceof Uint8Array)) throw new Error('工程文件数据格式错误');
    return { path: safeRelativePath(file.path), data: Buffer.from(file.data) };
  });
  validatePaths(snapshot.map((file) => file.path));
  if (!snapshot.some((file) => file.path === 'workspace.json')) throw new Error('工程缺少 workspace.json，未执行保存');
  // Snapshot all bytes before the first async operation. A caller cannot mutate
  // a Buffer after validation and change what is written on a later iteration.
  return snapshot.sort((left, right) => Number(left.path === 'workspace.json') - Number(right.path === 'workspace.json'));
}

const sameIdentity = (left, right) => left.dev === right.dev && left.ino === right.ino;
const maybeStat = async (target) => {
  try { return await fs.lstat(target); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
};

function createFolderStore() {
  const grants = new Map();

  async function checkRoot(grant) {
    const current = await fs.lstat(grant.selectedPath);
    if (!current.isDirectory() || current.isSymbolicLink() || !sameIdentity(current, grant.identity) || await fs.realpath(grant.selectedPath) !== grant.root) {
      throw new Error('所选文件夹已被移动或替换，请重新打开工程');
    }
    return grant.root;
  }

  function capability(owner, token) {
    const grant = typeof token === 'string' ? grants.get(token) : undefined;
    if (!grant || grant.owner !== owner) throw new Error('文件夹授权无效，请重新选择工程文件夹');
    return grant;
  }

  async function assertDirectory(grant, target) {
    await checkRoot(grant);
    const relative = path.relative(grant.root, target);
    if (relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) throw new Error('文件夹超出工程范围');
    let current = grant.root;
    for (const part of relative.split(path.sep).filter(Boolean)) {
      current = path.join(current, part);
      const info = await fs.lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`工程路径包含符号链接或非文件夹：${part}`);
    }
    if (await fs.realpath(target) !== target) throw new Error('工程文件夹指向了外部路径');
  }

  async function authorize(owner, selectedPath) {
    if (typeof selectedPath !== 'string' || !path.isAbsolute(selectedPath)) throw new Error('请选择本地文件夹');
    const identity = await fs.lstat(selectedPath);
    if (identity.isSymbolicLink() || !identity.isDirectory()) throw new Error('请直接选择工程文件夹，不要选择符号链接');
    const root = await fs.realpath(selectedPath);
    const token = randomUUID();
    const grant = { owner, selectedPath, root, identity, queue: Promise.resolve() };
    grants.set(token, grant);
    await checkRoot(grant);
    return { token, name: path.basename(selectedPath) };
  }

  async function collect(grant, readBytes) {
    const files = [];
    const visit = async (directory, prefix) => {
      await assertDirectory(grant, directory);
      const entries = await fs.readdir(directory, { withFileTypes: true });
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (ignored.has(entry.name)) continue;
        const relative = safeRelativePath(`${prefix}${entry.name}`);
        const target = path.join(directory, entry.name);
        await assertDirectory(grant, directory);
        const info = await fs.lstat(target);
        if (info.isSymbolicLink()) throw new Error(`工程包含符号链接，请改为实际文件：${relative}`);
        if (info.isDirectory()) await visit(target, `${relative}/`);
        else if (info.isFile()) {
          if (!readBytes) { files.push({ path: relative }); continue; }
          const handle = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
          try {
            if (!sameIdentity(info, await handle.stat())) throw new Error(`文件在读取时被替换：${relative}`);
            files.push({ path: relative, data: new Uint8Array(await handle.readFile()) });
          } finally { await handle.close(); }
        } else throw new Error(`工程包含不支持的特殊文件：${relative}`);
      }
    };
    await visit(grant.root, '');
    await checkRoot(grant);
    validatePaths(files.map((file) => file.path));
    return files;
  }

  async function read(owner, token) {
    const grant = capability(owner, token);
    await grant.queue;
    return collect(grant, true);
  }

  async function hasFiles(owner, token) {
    const grant = capability(owner, token);
    await checkRoot(grant);
    return (await fs.readdir(grant.root)).some((name) => name !== '.DS_Store');
  }

  async function preflight(grant, snapshot) {
    await checkRoot(grant);
    // Check all output prefixes against actual sibling names before touching any
    // content. Unrelated files are never read, deleted, or re-serialized.
    for (const file of snapshot) {
      const parts = file.path.split('/');
      let directory = grant.root;
      for (let index = 0; index < parts.length; index++) {
        const part = parts[index];
        const target = path.join(directory, part);
        await assertDirectory(grant, directory);
        const names = await fs.readdir(directory);
        const clash = names.find((name) => keyOf(name) === keyOf(part) && name !== part);
        if (clash) throw new Error(`目标文件夹有大小写冲突：${clash} / ${part}`);
        const info = await maybeStat(target);
        if (!info) break;
        if (info.isSymbolicLink()) throw new Error(`不能写入符号链接：${file.path}`);
        if (index < parts.length - 1 && !info.isDirectory()) throw new Error(`目标父路径不是文件夹：${file.path}`);
        if (index === parts.length - 1 && !info.isFile()) throw new Error(`目标路径不是普通文件：${file.path}`);
        directory = target;
      }
    }
  }

  async function writeAtomic(grant, file) {
    const parts = file.path.split('/');
    const filename = parts.pop();
    let directory = grant.root;
    for (const part of parts) {
      await assertDirectory(grant, directory);
      const child = path.join(directory, part);
      const info = await maybeStat(child);
      if (!info) await fs.mkdir(child, { mode: 0o700 });
      else if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`目标文件夹被替换：${file.path}`);
      directory = child;
    }
    await assertDirectory(grant, directory);
    const directoryIdentity = await fs.lstat(directory);
    const destination = path.join(directory, filename);
    const previous = await maybeStat(destination);
    if (previous && (previous.isSymbolicLink() || !previous.isFile())) throw new Error(`目标文件被替换：${file.path}`);
    const temporary = path.join(directory, `.zhijian-${randomUUID()}.tmp`);
    let handle;
    try {
      handle = await fs.open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, previous ? previous.mode & 0o777 : 0o600);
      await handle.writeFile(file.data);
      await handle.sync();
      await handle.close();
      handle = undefined;
      await assertDirectory(grant, directory);
      if (!sameIdentity(directoryIdentity, await fs.lstat(directory))) throw new Error('目标文件夹在保存时被替换');
      const current = await maybeStat(destination);
      if (current && (current.isSymbolicLink() || !current.isFile()) || Boolean(current) !== Boolean(previous) || current && !sameIdentity(current, previous)) throw new Error(`目标文件在保存时被替换：${file.path}`);
      await fs.rename(temporary, destination);
    } finally {
      if (handle) await handle.close();
      // Never unlink through a directory whose identity changed during a write.
      try {
        await assertDirectory(grant, directory);
        if (sameIdentity(directoryIdentity, await fs.lstat(directory))) await fs.unlink(temporary).catch((error) => { if (error.code !== 'ENOENT') throw error; });
      } catch { /* Preserve the original error and leave recovery data untouched. */ }
    }
  }

  async function save(owner, token, files) {
    const grant = capability(owner, token);
    const snapshot = validateSnapshot(files);
    const operation = grant.queue.then(async () => {
      await preflight(grant, snapshot);
      for (const file of snapshot) await writeAtomic(grant, file);
      await checkRoot(grant);
    });
    grant.queue = operation.catch(() => {});
    return operation;
  }

  async function exportArchive(owner, selectedPath, data) {
    if (!(data instanceof Uint8Array) || !/\.zip$/i.test(selectedPath)) throw new Error('导出文件必须是 ZIP 压缩包');
    const file = { path: safeRelativePath(path.basename(selectedPath)), data: Buffer.from(data) };
    const selection = await authorize(owner, path.dirname(selectedPath));
    const grant = capability(owner, selection.token);
    try {
      await preflight(grant, [file]);
      await writeAtomic(grant, file);
    } finally { grants.delete(selection.token); }
  }

  function revokeOwner(owner) {
    for (const [token, grant] of grants) if (grant.owner === owner) grants.delete(token);
  }
  return { authorize, read, hasFiles, save, exportArchive, revokeOwner };
}

module.exports = { createFolderStore, safeRelativePath, validatePaths, validateSnapshot };
