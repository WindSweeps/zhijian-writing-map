/** Native folder adapter for the existing portable workspace format.
 * The browser adapter cannot inspect symlinks or pin directory identity. This
 * adapter grants opaque, owner-scoped folder capabilities after a native picker.
 * Security and byte-roundtrip fixtures live in tests/desktop-files.test.ts.
 */
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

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

function validateSnapshot(files, { incremental = false } = {}) {
  if (!Array.isArray(files) || !files.length) throw new Error('工程文件列表为空');
  const snapshot = files.map((file) => {
    if (!file || typeof file !== 'object' || !(file.data instanceof Uint8Array)) throw new Error('工程文件数据格式错误');
    return { path: safeRelativePath(file.path), data: Buffer.from(file.data) };
  });
  validatePaths(snapshot.map((file) => file.path));
  if (!incremental && !snapshot.some((file) => file.path === 'workspace.json')) throw new Error('工程缺少 workspace.json，未执行保存');
  // Snapshot all bytes before the first async operation. A caller cannot mutate
  // a Buffer after validation and change what is written on a later iteration.
  return snapshot.sort((left, right) => Number(left.path === 'workspace.json') - Number(right.path === 'workspace.json'));
}

const sameIdentity = (left, right) => left.dev === right.dev && left.ino === right.ino;
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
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

  async function readRegularFile(grant, relative, target, info) {
    const handle = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const current = await handle.stat();
      if (!current.isFile() || !sameIdentity(info, current)) throw new Error(`文件在读取时被替换：${relative}`);
      await assertDirectory(grant, path.dirname(target));
      const data = await handle.readFile();
      await assertDirectory(grant, path.dirname(target));
      return data;
    } finally { await handle.close(); }
  }

  async function collect(grant, readBytes, { hashes = false, include = () => true } = {}) {
    const files = [];
    const visit = async (directory, prefix) => {
      await assertDirectory(grant, directory);
      const entries = await fs.readdir(directory, { withFileTypes: true });
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (ignored.has(entry.name)) continue;
        const relative = safeRelativePath(`${prefix}${entry.name}`);
        if (!include(relative)) continue;
        const target = path.join(directory, entry.name);
        await assertDirectory(grant, directory);
        const info = await fs.lstat(target);
        if (info.isSymbolicLink()) throw new Error(`工程包含符号链接，请改为实际文件：${relative}`);
        if (info.isDirectory()) await visit(target, `${relative}/`);
        else if (info.isFile()) {
          const data = readBytes || hashes ? await readRegularFile(grant, relative, target, info) : null;
          files.push(readBytes
            ? { path: relative, data: new Uint8Array(data) }
            : { path: relative, size: data?.length ?? info.size, mtimeMs: info.mtimeMs, ...(hashes && { sha256: sha256(data) }) });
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

  function enqueue(grant, run) {
    const operation = grant.queue.then(run);
    grant.queue = operation.catch(() => {});
    return operation;
  }

  async function list(owner, token, options) {
    const grant = capability(owner, token);
    return enqueue(grant, () => collect(grant, false, options));
  }

  async function readFile(owner, token, relative) {
    const grant = capability(owner, token);
    const target = path.join(grant.root, safeRelativePath(relative));
    await grant.queue;
    await assertDirectory(grant, path.dirname(target));
    const info = await fs.lstat(target);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error(`工程路径不是普通文件：${relative}`);
    return readRegularFile(grant, relative, target, info);
  }

  async function hasFiles(owner, token) {
    const grant = capability(owner, token);
    await checkRoot(grant);
    return (await fs.readdir(grant.root)).some((name) => name !== '.DS_Store');
  }

  async function preflight(grant, snapshot, directories) {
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
        if (info.isDirectory() && directories) {
          const known = directories.get(target);
          if (known && !sameIdentity(known, info)) throw new Error(`目标文件夹在保存时被替换：${target}`);
          directories.set(target, info);
        }
        directory = target;
      }
    }
  }

  async function checkPinnedDirectory(grant, directories, directory) {
    await assertDirectory(grant, directory);
    for (let current = directory; current !== grant.root; current = path.dirname(current)) {
      const expected = directories.get(current);
      const actual = await fs.lstat(current);
      if (!expected || !actual.isDirectory() || !sameIdentity(expected, actual)) {
        throw new Error(`目标文件夹在保存时被替换：${current}`);
      }
    }
    await checkRoot(grant);
  }

  async function ensureDirectory(grant, directories, created, directory) {
    if (directory === grant.root) return checkRoot(grant);
    const parent = path.dirname(directory);
    await ensureDirectory(grant, directories, created, parent);
    if (!directories.has(directory)) {
      await checkPinnedDirectory(grant, directories, parent);
      await fs.mkdir(directory, { mode: 0o700 });
      directories.set(directory, await fs.lstat(directory));
      created.push(directory);
    }
    await checkPinnedDirectory(grant, directories, directory);
  }

  async function recoveryDirectory(grant, directories, directory) {
    if (directory === grant.root) return checkRoot(grant);
    const parent = await recoveryDirectory(grant, directories, path.dirname(directory));
    const expected = directories.get(directory);
    const original = path.join(parent, path.basename(directory));
    const matches = (info) => info?.isDirectory() && sameIdentity(expected, info);
    if (matches(await maybeStat(original))) return original;
    // A renamed directory may still contain this batch's backups.
    for (const name of await fs.readdir(parent)) {
      const candidate = path.join(parent, name);
      if (matches(await maybeStat(candidate))) return candidate;
    }
    throw new Error(`无法找到保存时使用的文件夹：${directory}`);
  }

  async function regularFile(grant, directories, directory, target, relative) {
    if (directories.has(directory) || directory === grant.root) {
      await checkPinnedDirectory(grant, directories, directory);
    } else {
      return null;
    }
    const info = await maybeStat(target);
    if (!info) return null;
    if (!info.isFile()) throw new Error(`目标路径不是普通文件：${relative}`);
    const data = await readRegularFile(grant, relative, target, info);
    await checkPinnedDirectory(grant, directories, directory);
    return { info, hash: sha256(data) };
  }

  async function saveIncremental(grant, snapshot, expectedHashes) {
    const directories = new Map();
    await preflight(grant, snapshot, directories);
    const entries = [];
    const conflicts = [];
    for (const file of snapshot) {
      const target = path.join(grant.root, file.path);
      const directory = path.dirname(target);
      const previous = await regularFile(grant, directories, directory, target, file.path);
      const previousHash = previous?.hash ?? null;
      if (expectedHashes && previousHash !== expectedHashes[file.path]) conflicts.push(file.path);
      const hash = sha256(file.data);
      entries.push({ file, target, directory, previous, hash });
    }
    if (conflicts.length) return { conflicts };

    const changes = entries.filter(entry => entry.previous?.hash !== entry.hash);
    const created = [];
    try {
      for (const entry of changes) {
        const { directory, previous, file } = entry;
        await ensureDirectory(grant, directories, created, directory);
        const stage = `.zhijian-stage-${randomUUID()}.tmp`;
        const handle = await fs.open(path.join(directory, stage), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, previous ? previous.info.mode & 0o777 : 0o600);
        entry.stage = stage;
        try {
          await checkPinnedDirectory(grant, directories, directory);
          await handle.writeFile(file.data);
          await handle.sync();
        } finally { await handle.close(); }
        await checkPinnedDirectory(grant, directories, directory);
      }

      await preflight(grant, snapshot, directories);
      for (const entry of changes) {
        const { directory, file, previous, target } = entry;
        const current = await regularFile(grant, directories, directory, target, file.path);
        if (current?.hash !== previous?.hash || current && !sameIdentity(current.info, previous.info)) {
          throw Object.assign(new Error(`磁盘文件已变更：${file.path}`), { conflicts: [file.path] });
        }
        if (previous) {
          const backup = `.zhijian-bak-${randomUUID()}.tmp`;
          const backupPath = path.join(directory, backup);
          await checkPinnedDirectory(grant, directories, directory);
          await fs.rename(target, backupPath);
          entry.backup = backup;
          const moved = await regularFile(grant, directories, directory, backupPath, file.path);
          if (!moved || moved.hash !== previous.hash || !sameIdentity(moved.info, previous.info)) {
            throw Object.assign(new Error(`磁盘文件已变更：${file.path}`), { conflicts: [file.path] });
          }
          await checkPinnedDirectory(grant, directories, directory);
          await fs.rename(path.join(directory, entry.stage), target);
        } else {
          await checkPinnedDirectory(grant, directories, directory);
          try {
            // Hard-linking a staged file fails atomically with EEXIST if another writer created the target.
            await fs.link(path.join(directory, entry.stage), target);
          } catch (linkError) {
            if (linkError && linkError.code === 'EEXIST') {
              throw Object.assign(new Error(`磁盘文件已变更：${file.path}`), { conflicts: [file.path] });
            }
            throw linkError;
          }
          await fs.unlink(path.join(directory, entry.stage));
        }
        entry.installed = true;
        entry.stage = undefined;
        await checkPinnedDirectory(grant, directories, directory);
      }
      for (const { directory } of changes) await checkPinnedDirectory(grant, directories, directory);
    } catch (error) {
      const failures = [];
      for (const entry of [...changes].reverse()) {
        if (!entry.stage && !entry.backup && !entry.installed) continue;
        try {
          const directory = await recoveryDirectory(grant, directories, entry.directory);
          const target = path.join(directory, path.basename(entry.target));
          if (entry.backup) await fs.rename(path.join(directory, entry.backup), target);
          else if (entry.installed) await fs.unlink(target);
          if (entry.stage) await fs.rm(path.join(directory, entry.stage), { force: true });
        } catch (failure) { failures.push(failure); }
      }
      for (const directory of created.reverse()) {
        try { await fs.rmdir(await recoveryDirectory(grant, directories, directory)); }
        catch (failure) { failures.push(failure); }
      }
      if (failures.length) throw new AggregateError([error, ...failures], '保存失败，无法完整恢复工作区', { cause: error });
      if (expectedHashes && error.conflicts) return { conflicts: error.conflicts };
      throw error;
    }
    const cleanupWarnings = [];
    for (const { backup, directory } of changes) {
      if (!backup) continue;
      try {
        await fs.unlink(path.join(await recoveryDirectory(grant, directories, directory), backup));
      } catch (cleanupError) {
        cleanupWarnings.push(`${backup}: ${cleanupError.message}`);
      }
    }
    return {
      saved: changes.map(({ file }) => file.path),
      hashes: Object.fromEntries(entries.map(({ file, hash }) => [file.path, hash])),
      ...(cleanupWarnings.length ? { cleanupWarnings } : {}),
    };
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

  async function save(owner, token, files, options) {
    const grant = capability(owner, token);
    const snapshot = validateSnapshot(files, options);
    const expectedHashes = options?.expectedHashes && { ...options.expectedHashes };
    return enqueue(grant, async () => {
      if (options?.incremental) return saveIncremental(grant, snapshot, expectedHashes);
      await preflight(grant, snapshot);
      for (const file of snapshot) await writeAtomic(grant, file);
      await checkRoot(grant);
    });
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
  return { authorize, read, list, readFile, hasFiles, save, exportArchive, revokeOwner };
}

module.exports = { createFolderStore, safeRelativePath, validatePaths, validateSnapshot };
