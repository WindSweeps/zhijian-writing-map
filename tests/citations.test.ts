import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import test from "node:test";
import { buildCitationIndex, extractPdfIdentifiers, matchBibliographyToPdfs, normalizeCiteKey, parseCitationTarget } from "../lib/citations.ts";
import { emptyWorkspace, loadWorkspace, serializeWorkspace, validateProject, type ProjectNode } from "../lib/workspace.ts";

const paper = (id: string, extra: Partial<ProjectNode> = {}): ProjectNode => ({
  id, title: id, kind: "pdf", path: `papers/${id}.pdf`, parentId: null, color: null,
  position: { x: 100, y: 100 }, page: 1, note: "", ...extra,
});
const project = (...nodes: ProjectNode[]) => ({ ...emptyWorkspace().project, nodes });

test("citation metadata validates, round-trips and keeps absent v2 keys absent", async () => {
  const bib = { authors: "A. Author and B. Author", year: "2026", venue: "PRL", doi: "10.1103/PhysRevLett.84.5029", url: "https://example.org/article", sourceFile: "original.pdf" };
  const annotated = paper("named", { citeKey: "Study2026", bib });
  const plain = paper("plain");
  const validated = validateProject(project(annotated, plain));
  assert.deepEqual(validated.nodes, [annotated, plain]);
  const output = await serializeWorkspace({ ...emptyWorkspace(), project: validated, assets: { [annotated.path]: new Blob(), [plain.path]: new Blob() } });
  const reopened = await loadWorkspace(output);
  assert.deepEqual(reopened.project.nodes, [annotated, plain]);
  const old = project(plain);
  const oldFiles = await serializeWorkspace({ ...emptyWorkspace(), project: old, assets: { [plain.path]: new Blob() } });
  assert.equal(await oldFiles.get("workspace.json")!.text(), `${JSON.stringify(old, null, 2)}\n`);
  assert.equal(Object.hasOwn(reopened.project.nodes[1], "citeKey"), false);
  assert.equal(Object.hasOwn(reopened.project.nodes[1], "bib"), false);
  assert.equal(normalizeCiteKey(" E\u0301Tude2026 "), "étude2026");
});

test("citation metadata rejects duplicates, controls and invalid bibliography fields", () => {
  assert.throws(() => validateProject(project(paper("a", { citeKey: "Study" }), paper("b", { citeKey: "study" }))), /citeKey 重复/);
  for (const citeKey of [null, 2026, " ", "a\nb", "a\u0085b"]) {
    assert.throws(() => validateProject(project({ ...paper("a"), citeKey } as ProjectNode)), /citeKey/);
  }
  for (const bib of [null, [], new Date(0), { authors: ["A. Author"] }, { archive: "arXiv" }, { year: 2026 }, { doi: undefined }]) {
    assert.throws(() => validateProject(project({ ...paper("a"), bib } as ProjectNode)), /bib/);
  }
});

test("PDF matching follows explicit mapping, highest arXiv version, journal coordinates and strong titles", () => {
  const pdfs = ["papers/2607.03820v1.pdf", "papers/2607.03820v2.pdf", "PhysRevLett.84.5029.pdf", "RevModPhys.77.633.pdf",
    "PhysRevA.64.063611.pdf", "PhysRevLett.92.160402.pdf", "PhysRevLett.93.020405.pdf", "Study2026.pdf", "Quantum-Critical-Spectroscopy-of-Ultracold-Atoms.pdf"];
  const entries = [
    { citeKey: "study2026", arxivId: "2607.03820" },
    { citeKey: "Mapped", sourceFile: "papers/2607.03820v1.pdf" },
    { citeKey: "Preprint", arxivId: "arXiv:2607.03820" },
    { citeKey: "PreprintDOI", doi: "10.48550/arXiv.2607.03820" },
    { citeKey: "PRL", doi: "https://doi.org/10.1103/PhysRevLett.84.5029" },
    { citeKey: "RMP", venue: "Rev. Mod. Phys. 77, 633" },
    { citeKey: "PRA", venue: "Physical Review A", volume: "64", pages: "063611–063619" },
    { citeKey: "PRL2", doi: "10.1103/PhysRevLett.92.160402" },
    { citeKey: "PRL3", doi: "10.1103/PhysRevLett.93.020405" },
    { citeKey: "Title", title: "Quantum critical spectroscopy: ultracold atoms" },
    { citeKey: "Weak", title: "Quantum critical spectroscopy of polar molecules" },
    { citeKey: "Unknown" },
  ];
  const match = matchBibliographyToPdfs(entries, pdfs);
  assert.deepEqual(match, matchBibliographyToPdfs(entries, [...pdfs].reverse()));
  assert.deepEqual(match.map(({ pdfFilename, reason }) => [pdfFilename, reason]), [
    [pdfs[7], "citeKey"], [pdfs[0], "citeKey"], [pdfs[1], "arxiv"], [pdfs[1], "arxiv"], [pdfs[2], "journal"],
    [pdfs[3], "journal"], [pdfs[4], "journal"], [pdfs[5], "journal"], [pdfs[6], "journal"], [pdfs[8], "title"], [null, "unmatched"], [null, "unmatched"],
  ]);
  assert.equal(match[2].arxivVersion, 2);
  assert.equal(extractPdfIdentifiers("papers/hep-th_9901001v3.pdf").arxivId, "arxiv:hep-th/9901001");
  assert.equal(extractPdfIdentifiers("notes_PhysRevA_64_063611_copy.pdf").journalId, "journal:pra:64:063611");
});

test("citation index prefers explicit PDF keys over identifiers and resolves filename/title aliases", () => {
  const v1 = paper("2607.03820v1");
  const v2 = paper("2607.03820v2");
  const journal = paper("Journal", { title: "PhysRevLett.84.5029", citeKey: "Article2026" });
  const explicit = paper("Exact", { citeKey: "2607.03820v1" });
  const index = buildCitationIndex([v1, v2, journal, explicit]);
  assert.equal(index.byKey.get("article2026"), journal);
  assert.equal(index.resolve("ARTICLE2026"), journal);
  assert.equal(index.resolve("arxiv:2607.03820"), v2);
  assert.equal(index.resolve("2607.03820"), v2);
  assert.equal(index.resolve("2607.03820v1"), explicit);
  assert.equal(index.resolve("PRL.84.5029"), journal);
  assert.equal(index.resolve("Unknown"), undefined);
});

test("folder discovery builds deduplicated citation links with pages and tolerates missing references", async () => {
  const source = new Blob(["# Root\n\n[Plain](cite:Study2026) [Page](cite:STUDY2026#page=3) [Duplicate](cite:study2026#page=3)\n\n[Later](cite:missing) [Invalid](cite:Study2026#page=0)\n\n`[Code](cite:Study2026#page=8)`\n"]);
  const workspace = await loadWorkspace(new Map([["note.md", source], ["papers/Study2026.pdf", new Blob()]]));
  const note = workspace.project.nodes.find(node => node.kind === "markdown")!;
  const pdf = workspace.project.nodes.find(node => node.kind === "pdf")!;
  assert.equal(workspace.warnings.length, 0);
  assert.deepEqual(workspace.project.links.map(link => [link.source, link.target, link.targetPage]), [[note.id, pdf.id, undefined], [note.id, pdf.id, 3]]);
  assert.deepEqual(parseCitationTarget("cite:Key%20One#page=2"), { citeKey: "Key One", page: 2 });
  for (const target of ["cite:%00", "cite:%FF", "cite:key#page=0", "cite:key#page=-1", "cite:key#page=9007199254740992"]) {
    assert.equal(parseCitationTarget(target), undefined);
  }
  const saved = await serializeWorkspace(workspace);
  const explicit = { ...workspace.project, nodes: [note, { ...pdf, citeKey: "Study2026" }], links: [] };
  saved.set("workspace.json", new Blob([JSON.stringify(explicit)]));
  const reopened = await loadWorkspace(saved);
  assert.deepEqual(reopened.project.links, []);
  assert.deepEqual(reopened.warnings, []);
});

test("folder discovery creates citation edges only for rendered Markdown links", async () => {
  const discover = async (markdown: string) => loadWorkspace(new Map([
    ["note.md", new Blob([markdown])],
    ["papers/Study2026.pdf", new Blob()],
  ]));
  const autolink = await discover("<cite:Study2026#page=2>");
  const note = autolink.project.nodes.find(node => node.kind === "markdown")!;
  const pdf = autolink.project.nodes.find(node => node.kind === "pdf")!;
  assert.deepEqual(autolink.project.links.map(link => [link.source, link.target, link.targetPage]), [[note.id, pdf.id, 2]]);
  assert.deepEqual((await discover("[unused]: cite:Study2026#page=2")).project.links, []);
  assert.deepEqual((await discover('<a href="papers/Study2026.pdf">raw</a>')).project.links, []);
});

test("local preview path validation rejects traversal, absolute paths, controls and internal files", async () => {
  const { workspacePath } = await import(new URL("../scripts/local-workspace-server.mjs", import.meta.url).href);
  assert.equal(workspacePath("papers/中文.pdf"), "papers/中文.pdf");
  for (const unsafe of ["../outside.md", "/outside.md", "C:/outside.md", "a/../outside.md", "a\u007fb", "a\u0085b", ".git/config", ".GIT/config"]) {
    assert.throws(() => workspacePath(unsafe), /路径/);
  }
});

test("local preview storage lists metadata, reads original bytes, saves incrementally and rejects symlinks", async (t) => {
  const { createFolderStore } = createRequire(import.meta.url)("../desktop/files.cjs");
  await mkdir("test-results", { recursive: true });
  const root = await mkdtemp(resolve("test-results/citations-server-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, "workspace");
  const site = join(root, "site");
  await mkdir(workspace);
  await mkdir(site);
  await writeFile(join(site, "index.html"), "outside workspace");
  const original = Buffer.from([37, 80, 68, 70, 0, 128, 255]);
  const pdf = join(workspace, "测试.pdf");
  const manifest = join(workspace, "workspace.json");
  await writeFile(pdf, original);
  await writeFile(manifest, "{}\n");
  const before = await stat(pdf);
  const folders = createFolderStore();
  const owner = Symbol("local preview test");
  const { token, name } = await folders.authorize(owner, workspace);
  const save = (files: { path: string; data: Buffer }[]) => folders.save(owner, token, files, { incremental: true });
  assert.equal(name, "workspace");
  const listing = await folders.list(owner, token);
  assert.deepEqual(listing.find((entry: { path: string }) => entry.path === "测试.pdf"), { path: "测试.pdf", size: original.length, mtimeMs: before.mtimeMs });
  assert.deepEqual(await folders.readFile(owner, token, "测试.pdf"), original);
  const changed = { path: "notes/sub.md", data: Buffer.from("中文 \r\n") };
  await save([changed, { path: "测试.pdf", data: original }]);
  assert.deepEqual(await readFile(join(workspace, changed.path)), changed.data);
  assert.equal((await stat(pdf)).mtimeMs, before.mtimeMs);
  assert.equal((await stat(pdf)).ino, before.ino);
  assert.equal(await readFile(manifest, "utf8"), "{}\n");
  await symlink(site, join(workspace, "linked"), "dir");
  await symlink(join(site, "index.html"), join(workspace, "linked.html"));
  await assert.rejects(folders.list(owner, token), /符号链接/);
  await assert.rejects(folders.readFile(owner, token, "linked/index.html"), /符号链接/);
  await assert.rejects(folders.readFile(owner, token, "linked.html"), /普通文件/);
  await assert.rejects(save([{ ...changed, data: Buffer.from("untouched") }, { ...changed, path: "linked/index.html" }]), /符号链接/);
  assert.deepEqual(await readFile(join(workspace, changed.path)), changed.data);
});

test("local preview rejects a stale HTTP save and retains the first client's edit", async (t) => {
  const { createLocalWorkspaceServer } = await import(new URL("../scripts/local-workspace-server.mjs", import.meta.url).href);
  await mkdir("test-results", { recursive: true });
  const root = await mkdtemp(resolve("test-results/citations-conflict-"));
  const site = join(root, "site");
  const workspace = join(root, "workspace");
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(site);
  await mkdir(workspace);
  const path = "note.md";
  const initial = "# Initial\n";
  await writeFile(join(workspace, path), initial);
  const server = await createLocalWorkspaceServer(workspace, site);
  await once(server.listen(0, "127.0.0.1"), "listening");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error?: Error) => error ? reject(error) : resolve());
  }));
  const api = `http://127.0.0.1:${server.address().port}/__local-workspace__`;
  const readHash = async () => {
    const response = await fetch(`${api}/manifest`);
    assert.equal(response.status, 200);
    const { files } = await response.json();
    const file = files.find((entry: { path: string }) => entry.path === path);
    assert.ok(file);
    return file.sha256;
  };
  const [hashA, hashB] = await Promise.all([readHash(), readHash()]);
  assert.equal(hashA, createHash("sha256").update(initial).digest("hex"));
  assert.equal(hashB, hashA);
  const save = (hash: string, data: string) => fetch(`${api}/save`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ files: [{ path, encoding: "utf8", data }], expectedHashes: { [path]: hash } }),
  });
  const editA = "# Client A\n";
  const first = await save(hashA, editA);
  assert.equal(first.status, 200);
  assert.deepEqual((await first.json()).saved, [path]);
  const stale = await save(hashB, "# Client B\n");
  assert.equal(stale.status, 409);
  assert.deepEqual((await stale.json()).conflicts, [path]);
  assert.equal(await readFile(join(workspace, path), "utf8"), editA);
});

test("incremental saving rolls back cleanly on real OS write failure without mutating fs", async (t) => {
  const { createFolderStore } = createRequire(import.meta.url)("../desktop/files.cjs");
  await mkdir("test-results", { recursive: true });
  const root = await mkdtemp(resolve("test-results/citations-rollback-"));
  const lockedDir = join(root, "locked");
  t.after(async () => {
    await chmod(lockedDir, 0o700).catch(() => {});
    await rm(root, { recursive: true, force: true });
  });
  const initial = await loadWorkspace(new Map([
    ["first.md", new Blob(["# Original first\n"])],
    ["locked/second.md", new Blob(["# Original second\n"])],
  ]));
  const originals = await serializeWorkspace(initial);
  await mkdir(lockedDir, { recursive: true });
  for (const [path, blob] of originals) {
    await writeFile(join(root, path), Buffer.from(await blob.arrayBuffer()));
  }
  const store = createFolderStore();
  const owner = Symbol("rollback test");
  const { token } = await store.authorize(owner, root);
  await chmod(lockedDir, 0o500);
  const changes = [
    { path: "first.md", data: Buffer.from("# Edited first\n") },
    { path: "locked/second.md", data: Buffer.from("# Edited second\n") },
    { path: "workspace.json", data: Buffer.from(JSON.stringify({ ...initial.project, title: "Edited project" })) },
  ];
  await assert.rejects(store.save(owner, token, changes, { incremental: true }), { code: "EACCES" });
  await chmod(lockedDir, 0o700);
  assert.deepEqual((await readdir(root)).sort(), ["first.md", "locked", "workspace.json"]);
  assert.deepEqual((await readdir(lockedDir)).sort(), ["second.md"]);
  for (const [path, blob] of originals) {
    assert.deepEqual(await readFile(join(root, path)), Buffer.from(await blob.arrayBuffer()));
  }
  const files: { path: string; data: Buffer }[] = await store.read(owner, token);
  const reopened = await loadWorkspace(new Map(files.map(({ path, data }) => [path, new Blob([new Uint8Array(data)])])));
  assert.deepEqual(reopened.project, initial.project);
  assert.deepEqual(reopened.documents, initial.documents);
  assert.deepEqual(reopened.warnings, []);
});
