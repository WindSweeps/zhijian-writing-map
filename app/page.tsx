"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { zip, unzipSync } from "fflate";
import { AnnotationsPanel, ArticleAnnotations } from "./components/AnnotationsPanel";
import { clearPdfDocumentCache, MarkdownPreview, PDFBibliography, PDFReader } from "./components/DocumentView";
import { MapCanvas } from "./components/MapCanvas";
import { PaneSeparator, SegmentedControl, trackSheen, useWorkspaceChrome } from "./components/WorkspaceChrome";
import { buildCitationIndex } from "../lib/citations";
import { LocalWorkspaceConflict, openLocalWorkspace, saveLocalWorkspace, type LocalWorkspaceConnection } from "../lib/local-workspace";
import type { DesktopCommand, DesktopFolder, DesktopFile } from "../lib/desktop";
import { emptyWorkspace, loadWorkspace, readDirectory, saveDirectory, serializeWorkspace, safePath, type Workspace, type ProjectAnnotation, type ProjectLink, type ProjectNode, type Project, type WorkspaceDirectoryHandle } from "../lib/workspace";

const palette = ["#427261", "#a3643e", "#496fa3", "#816497", "#a35760"];
type Directory = WorkspaceDirectoryHandle & { name: string; requestPermission?: (options: { mode: "readwrite" }) => Promise<string> };
type LocalWindow = Window & { showDirectoryPicker?: (options: { mode: "readwrite" }) => Promise<Directory> };
const uid = () => crypto.randomUUID();
const fileName = (path: string) => path.split("/").pop() || path;

function Icon({ name }: { name: "map" | "file" | "folder" | "save" | "plus" | "link" | "arrow" | "download" | "close" | "search" | "sun" | "moon" }) {
  const paths = { map: "M4 5h5v5H4zM15 14h5v5h-5zM15 3h5v5h-5zM9 7h3v10h3M12 5h3", file: "M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6", folder: "M3 6h7l2 3h9v11H3zM3 6V4h7l2 2h8v3", save: "M4 3h14l3 3v15H3V3zM7 3v6h10V3M7 21v-8h10v8", plus: "M12 5v14M5 12h14", link: "M10 14l4-4M8 16l-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0M13 17a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-1 1", arrow: "M5 12h14M13 6l6 6-6 6", download: "M12 3v12M7 10l5 5 5-5M4 17v4h16v-4", close: "M6 6l12 12M6 18L18 6", search: "M15 15l6 6M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0" };
  const appearance = { sun: "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z", moon: "M20 15.6A8.5 8.5 0 0 1 8.4 4 8.5 8.5 0 1 0 20 15.6Z" };
  return <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={name === "sun" || name === "moon" ? appearance[name] : paths[name]} /></svg>;
}

function appendToIndex<K, V>(index: Map<K, V[]>, key: K, value: V) {
  const values = index.get(key);
  if (values) values.push(value);
  else index.set(key, [value]);
}

function hasOpenUnrepliedAnnotation(node?: ProjectNode): boolean {
  return Boolean(node?.annotations?.some(annotation => !annotation.collapsed && !annotation.replies?.length));
}

export default function Home() {
  const chrome = useWorkspaceChrome();
  const [workspace, setWorkspace] = useState<Workspace>(emptyWorkspace);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [directoryName, setDirectoryName] = useState("");
  const [search, setSearch] = useState("");
  const [editorMode, setEditorMode] = useState<"edit" | "preview">("edit");
  const [inspectorTab, setInspectorTab] = useState<"content" | "relations">("content");
  const [annotationDrawer, setAnnotationDrawer] = useState<string | null>(null);
  const [workspaceSession, setWorkspaceSession] = useState(0);
  const [linkTarget, setLinkTarget] = useState("");
  const [linkLabel, setLinkLabel] = useState("");
  const [linkPage, setLinkPage] = useState(1);
  const [mobilePane, setMobilePane] = useState<"files" | "map" | "reader">("map");
  const directory = useRef<Directory | null>(null);
  const desktopDirectory = useRef<DesktopFolder | null>(null);
  const localConnection = useRef<LocalWorkspaceConnection | null>(null);
  const localSaving = useRef(false);
  const desktopCommands = useRef<Partial<Record<DesktopCommand, () => void>>>({});
  const currentWorkspace = useRef(workspace);
  currentWorkspace.current = workspace;
  const currentActiveId = useRef<string | null>(null);
  currentActiveId.current = activeId;
  const dismissedDrawersRef = useRef<Set<string>>(new Set());
  const importInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const archiveInput = useRef<HTMLInputElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const revision = useRef(0);
  const markdownEditor = useRef<HTMLTextAreaElement>(null);
  const markdownPreview = useRef<HTMLDivElement>(null);
  const annotationToggle = useRef<HTMLButtonElement>(null);
  const { project } = workspace;
  const nodes = project.nodes;
  const nodeById = useMemo(() => new Map(nodes.map(node => [node.id, node])), [nodes]);
  const nodeByPath = useMemo(() => new Map(nodes.map(node => [node.path, node])), [nodes]);
  const currentNodeById = useRef(nodeById);
  currentNodeById.current = nodeById;
  const currentNodeByPath = useRef(nodeByPath);
  currentNodeByPath.current = nodeByPath;
  const citationCache = useRef<{ signature: string; index: Map<string, ProjectNode> } | null>(null);
  const childrenByParent = useMemo(() => {
    const index = new Map<string | null, ProjectNode[]>();
    for (const node of nodes) appendToIndex(index, node.parentId, node);
    return index;
  }, [nodes]);
  const resolvedColorById = useMemo(() => {
    const colors = new Map<string, string>();
    const pending = [...(childrenByParent.get(null) ?? [])];
    while (pending.length) {
      const node = pending.pop()!;
      const inherited = node.parentId ? colors.get(node.parentId) : undefined;
      colors.set(node.id, node.color ?? inherited ?? palette[0]);
      for (const child of childrenByParent.get(node.id) ?? []) pending.push(child);
    }
    return colors;
  }, [childrenByParent]);
  const { linkCountById, linksById, outgoingById } = useMemo(() => {
    const linkCountById = new Map<string, number>();
    const linksById = new Map<string, ProjectLink[]>();
    const outgoingById = new Map<string, ProjectLink[]>();
    for (const link of project.links) {
      appendToIndex(outgoingById, link.source, link);
      for (const id of link.source === link.target ? [link.source] : [link.source, link.target]) {
        appendToIndex(linksById, id, link);
        linkCountById.set(id, (linkCountById.get(id) ?? 0) + 1);
      }
    }
    return { linkCountById, linksById, outgoingById };
  }, [project.links]);
  const citationIndex = useMemo(() => {
    // Markdown only needs citation identity and display text. Reading pages and map positions can change independently.
    const pdfs = nodes.filter(node => node.kind === "pdf");
    const signature = JSON.stringify(pdfs.map(node => [node.path, node.title, node.citeKey, node.bib?.sourceFile]));
    if (citationCache.current?.signature !== signature) citationCache.current = { signature, index: buildCitationIndex(pdfs).byKey };
    return citationCache.current.index;
  }, [nodes]);
  const active = activeId ? nodeById.get(activeId) : undefined;
  const activeLinks = (activeId && linksById.get(activeId)) || [];
  const excludedParentIds = useMemo(() => {
    const excluded = new Set<string>();
    const pending = activeId ? [activeId] : [];
    while (pending.length) {
      const id = pending.pop()!;
      excluded.add(id);
      for (const child of childrenByParent.get(id) ?? []) pending.push(child.id);
    }
    return excluded;
  }, [activeId, childrenByParent]);
  const filtered = nodes.filter(n => `${n.title} ${n.path}`.toLowerCase().includes(search.toLowerCase()));
  const zoom = project.view.zoom;

  useEffect(() => {
    const preventLoss = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", preventLoss);
    return () => window.removeEventListener("beforeunload", preventLoss);
  }, [dirty]);

  useEffect(() => window.zhijianDesktop?.onCommand(command => desktopCommands.current[command]?.()), []);

  const change = useCallback((update: (old: Workspace) => Workspace) => {
    revision.current += 1;
    setWorkspace(update);
    setDirty(true);
    setNotice("");
  }, []);
  const updateProject = useCallback((patch: Partial<Project>) => { change(w => ({ ...w, project: { ...w.project, ...patch } })); }, [change]);
  const updateNode = useCallback((id: string, patch: Partial<ProjectNode>) => { change(w => ({ ...w, project: { ...w.project, nodes: w.project.nodes.map(n => n.id === id ? { ...n, ...patch } : n) } })); }, [change]);
  const commitNodePosition = useCallback((id: string, position: ProjectNode["position"]) => updateNode(id, { position }), [updateNode]);
  const commitLinkLabelPosition = useCallback((id: string, labelPosition?: number) => {
    const existing = currentWorkspace.current.project.links.find(link => link.id === id);
    if (!existing || existing.labelPosition === labelPosition) return;
    change(w => ({
      ...w,
      project: {
        ...w.project,
        links: w.project.links.map(link => {
          if (link.id !== id) return link;
          if (labelPosition === undefined) {
            const next: ProjectLink = { ...link };
            delete next.labelPosition;
            return next;
          }
          return { ...link, labelPosition };
        }),
      },
    }));
  }, [change]);
  const updateActivePage = useCallback((page: number) => { if (activeId) updateNode(activeId, { page }); }, [activeId, updateNode]);
  const changeZoom = useCallback((zoom: number) => change(w => ({ ...w, project: { ...w.project, view: { ...w.project.view, zoom } } })), [change]);
  function updateAnnotations(id: string, update: (annotations: ProjectAnnotation[]) => ProjectAnnotation[]) {
    change(w => ({ ...w, project: { ...w.project, nodes: w.project.nodes.map(node => {
      if (node.id !== id) return node;
      const annotations = update(node.annotations ?? []);
      const next: ProjectNode = { ...node, annotations };
      if (!annotations.length) delete next.annotations;
      return next;
    }) } }));
  }
  function selectedQuote() {
    const editor = markdownEditor.current;
    if (editor) return editor.value.slice(editor.selectionStart, editor.selectionEnd);
    const preview = markdownPreview.current;
    const selection = window.getSelection();
    if (!preview || !selection || selection.isCollapsed || !preview.contains(selection.anchorNode) || !preview.contains(selection.focusNode)) return "";
    return selection.toString();
  }
  const selectNode = useCallback((id: string, page?: number, nodeOverride?: ProjectNode) => {
    const sameNode = id === currentActiveId.current;
    setActiveId(id); setInspectorTab("content"); setLinkTarget(""); setMobilePane("reader");
    if (!sameNode) {
      const targetNode = nodeOverride ?? currentNodeById.current.get(id);
      setAnnotationDrawer(hasOpenUnrepliedAnnotation(targetNode) && !dismissedDrawersRef.current.has(id) ? id : null);
    }
    if (page) updateNode(id, { page });
  }, [updateNode]);
  function editAnnotations(id: string) {
    dismissedDrawersRef.current.delete(id);
    selectNode(id);
    setAnnotationDrawer(id);
    requestAnimationFrame(() => annotationToggle.current?.focus());
  }
  const handleError = useCallback((value: unknown) => {
    if (value instanceof Error && value.name === "AbortError") return;
    setError(value instanceof Error ? value.message : String(value));
  }, []);
  function discardConfirmed() { return !dirty || window.confirm("当前修改尚未保存。继续将关闭当前工程，是否继续？"); }
  const activate = useCallback((next: Workspace, handle: Directory | null = null, isDirty = false, nativeFolder: DesktopFolder | null = null, connection: LocalWorkspaceConnection | null = null) => {
    clearPdfDocumentCache();
    directory.current = handle;
    desktopDirectory.current = nativeFolder;
    localConnection.current = connection;
    dismissedDrawersRef.current = new Set();
    const initialNode = next.project.nodes[0];
    setDirectoryName(connection?.name || nativeFolder?.name || handle?.name || ""); setWorkspace(next); revision.current += 1;
    setDirty(isDirty); setActiveId(initialNode?.id || null); setInspectorTab("content"); setSearch(""); setError("");
    setWorkspaceSession(session => session + 1);
    setAnnotationDrawer(initialNode && hasOpenUnrepliedAnnotation(initialNode) ? initialNode.id : null);
    setNotice(next.warnings.length ? next.warnings.join("；") : `已打开 · ${next.project.title}`);
  }, []);

  useEffect(() => {
    if (!["127.0.0.1", "localhost"].includes(window.location.hostname) ||
      new URLSearchParams(window.location.search).get("localWorkspace") !== "1") return;
    const controller = new AbortController();
    setBusy(true);
    void openLocalWorkspace(controller.signal).then(({ workspace: next, connection, dirty }) => {
      if (!controller.signal.aborted) activate(next, null, dirty, null, connection);
    }).catch(error => {
      if (!controller.signal.aborted) {
        handleError(error);
        controller.abort();
        setBusy(false);
      }
    }).finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [activate, handleError]);

  async function openFolder() {
    if (!discardConfirmed()) return;
    if (window.zhijianDesktop) {
      setBusy(true); setError("");
      try {
        const selected = await window.zhijianDesktop.openFolder();
        if (!selected) return;
        const files = new Map(selected.files.map(file => [safePath(file.path), new Blob([file.data as BlobPart])]));
        activate(await loadWorkspace(files, selected.name), null, !files.has("workspace.json"), { token: selected.token, name: selected.name });
      } catch (e) { handleError(e); } finally { setBusy(false); }
      return;
    }
    const picker = (window as LocalWindow).showDirectoryPicker;
    if (!picker) { folderInput.current?.click(); return; }
    try {
      const handle = await picker.call(window, { mode: "readwrite" });
      setBusy(true); setError("");
      const files = await readDirectory(handle);
      activate(await loadWorkspace(files, handle.name), handle, !files.has("workspace.json"));
    } catch (e) { handleError(e); } finally { setBusy(false); }
  }
  async function openFolderFiles(list: FileList | null) {
    if (!list?.length) return;
    setBusy(true); setError("");
    try {
      const files = new Map<string, Blob>();
      for (const file of Array.from(list)) files.set(file.webkitRelativePath.split("/").slice(1).join("/"), file);
      activate(await loadWorkspace(files, list[0].webkitRelativePath.split("/")[0]), null, !files.has("workspace.json"));
    } catch (e) { handleError(e); } finally { setBusy(false); }
  }
  async function openArchive(file?: File) {
    if (!file) return;
    setBusy(true); setError("");
    try {
      const entries = unzipSync(new Uint8Array(await file.arrayBuffer()));
      const files = new Map<string, Blob>();
      for (const [path, bytes] of Object.entries(entries)) if (!path.endsWith("/")) files.set(safePath(path), new Blob([bytes as BlobPart]));
      activate(await loadWorkspace(files, file.name.replace(/\.zip$/i, "")));
    } catch (e) { handleError(e); } finally { setBusy(false); }
  }
  function newProject() {
    if (!discardConfirmed()) return;
    activate(emptyWorkspace(), null, true);
    setNotice("空白工程已创建，可新建 Markdown 或导入资料。");
  }
  async function save(asNew = false) {
    const connection = localConnection.current;
    if (connection && !asNew) {
      if (localSaving.current) return;
      localSaving.current = true;
      setBusy(true); setError("");
      try {
        const atRevision = revision.current;
        await saveLocalWorkspace(currentWorkspace.current, connection);
        if (revision.current === atRevision) setDirty(false);
        setNotice(`已保存到文件夹 · ${connection.name}`);
      } catch (e) {
        if (e instanceof LocalWorkspaceConflict) {
          setError(`${e.message}：${e.conflicts.join("、")}`);
          setDirty(true);
        } else handleError(e);
      } finally { localSaving.current = false; setBusy(false); }
      return;
    }
    if (window.zhijianDesktop) {
      setBusy(true); setError("");
      try {
        const atRevision = revision.current;
        const output = await serializeWorkspace(currentWorkspace.current);
        let folder = asNew ? null : desktopDirectory.current;
        if (!folder) {
          const selected = await window.zhijianDesktop.chooseSaveFolder();
          if (!selected) return;
          if (selected.hasFiles && !window.confirm("此文件夹已有文件。保存会覆盖工程中的同名文件，其他文件会保留。继续保存？")) return;
          folder = { token: selected.token, name: selected.name };
        }
        const files: DesktopFile[] = await Promise.all([...output].map(async ([path, blob]) => ({ path, data: new Uint8Array(await blob.arrayBuffer()) })));
        await window.zhijianDesktop.saveFolder(folder.token, files);
        desktopDirectory.current = folder; directory.current = null; setDirectoryName(folder.name);
        if (revision.current === atRevision) setDirty(false);
        setNotice(`已保存到文件夹 · ${folder.name}`);
      } catch (e) { handleError(e); } finally { setBusy(false); }
      return;
    }
    const picker = (window as LocalWindow).showDirectoryPicker;
    if (!picker) { await exportArchive(); return; }
    try {
      let handle = asNew ? null : directory.current;
      if (!handle) {
        handle = await picker.call(window, { mode: "readwrite" });
        const existing = await readDirectory(handle);
        if (existing.size && !window.confirm("此文件夹已有文件。保存会覆盖工程中的同名文件，其他文件会保留。继续保存？")) return;
      }
      if (handle.requestPermission && await handle.requestPermission({ mode: "readwrite" }) !== "granted") throw new Error("未获得文件夹写入权限。请重新选择文件夹或导出工程 ZIP。");
      setBusy(true); setError("");
      const atRevision = revision.current;
      await saveDirectory(handle, currentWorkspace.current);
      localConnection.current = null; directory.current = handle; setDirectoryName(handle.name);
      if (revision.current === atRevision) setDirty(false);
      setNotice(`已保存到文件夹 · ${handle.name}`);
    } catch (e) { handleError(e); } finally { setBusy(false); }
  }
  async function exportArchive() {
    setBusy(true); setError("");
    try {
      const atRevision = revision.current;
      const files = await serializeWorkspace(currentWorkspace.current);
      const entries: Record<string, Uint8Array> = {};
      for (const [path, blob] of files) entries[path] = new Uint8Array(await blob.arrayBuffer());
      const bytes = await new Promise<Uint8Array>((resolve, reject) => zip(entries, { level: 1 }, (e, data) => e ? reject(e) : resolve(data)));
      const archiveName = `${project.title.replace(/[\\/:*?"<>|]/g, "-") || "枝间工程"}.zip`;
      if (window.zhijianDesktop) {
        if (!await window.zhijianDesktop.exportArchive(archiveName, bytes)) return;
      } else {
        const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/zip" }));
        const a = document.createElement("a"); a.href = url; a.download = archiveName; a.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 30000);
      }
      const connected = directory.current || desktopDirectory.current || localConnection.current;
      if (!connected && revision.current === atRevision) setDirty(false);
      setNotice(connected ? "已导出工程副本；当前文件夹尚需点击保存。" : "工程 ZIP 已导出，解压后可直接打开文件夹。");
    } catch (e) { handleError(e); } finally { setBusy(false); }
  }
  function addMarkdown(parentId: string | null = null) {
    const id = uid(), parent = parentId ? nodeById.get(parentId) : undefined;
    const node: ProjectNode = { id, title: "未命名笔记", kind: "markdown", path: `content/${id}.md`, parentId, color: null, position: parent ? { x: parent.position.x + 320, y: parent.position.y + 180 } : { x: 60 + (nodes.length % 3) * 310, y: 70 + Math.floor(nodes.length / 3) * 200 }, page: 1, note: "" };
    change(w => ({ ...w, project: { ...w.project, nodes: [...w.project.nodes, node] }, documents: { ...w.documents, [id]: "" } }));
    selectNode(id, undefined, node); setEditorMode("edit");
  }
  async function importFiles(list: FileList | null) {
    if (!list?.length) return;
    setBusy(true); setError("");
    try {
      const key = (path: string) => path.normalize("NFC").toLocaleLowerCase("en-US");
      const files = new Map<string, Blob>(), used = new Set([...nodes.map(n => n.path), ...Object.keys(workspace.assets)].map(key));
      const skipped: string[] = [];
      for (const file of Array.from(list)) {
        const path = safePath(file.name);
        if (used.has(key(path))) { skipped.push(path); continue; }
        used.add(key(path)); files.set(path, file);
      }
      const incoming = await loadWorkspace(files, project.title);
      const idMap = new Map(incoming.project.nodes.map(n => [n.id, uid()]));
      const incomingNodes = incoming.project.nodes.map((n, i) => ({ ...n, id: idMap.get(n.id)!, parentId: n.parentId ? idMap.get(n.parentId)! : null, position: { x: 60 + ((nodes.length + i) % 3) * 310, y: 70 + Math.floor((nodes.length + i) / 3) * 200 } }));
      const docs = Object.fromEntries(Object.entries(incoming.documents).map(([id, text]) => [idMap.get(id)!, text]));
      const links = incoming.project.links.map(l => ({ ...l, id: uid(), source: idMap.get(l.source)!, target: idMap.get(l.target)! }));
      const imageAssets = Object.fromEntries([...files].filter(([path]) => /\.(png|jpe?g|webp|gif)$/i.test(path)));
      const next = { ...currentWorkspace.current, project: { ...currentWorkspace.current.project, nodes: [...currentWorkspace.current.project.nodes, ...incomingNodes], links: [...currentWorkspace.current.project.links, ...links] }, documents: { ...currentWorkspace.current.documents, ...docs }, assets: { ...currentWorkspace.current.assets, ...incoming.assets, ...imageAssets } };
      // Validate the complete merged project before applying an import.
      await serializeWorkspace(next);
      if (incomingNodes.length || Object.keys(imageAssets).length) change(() => next);
      if (incomingNodes[0]) selectNode(incomingNodes[0].id, undefined, incomingNodes[0]);
      setNotice(`已导入 ${incomingNodes.length} 个文档、${Object.keys(imageAssets).length} 张图片${skipped.length ? `；跳过同名文件：${skipped.join("、")}` : ""}${incoming.warnings.length ? `；${incoming.warnings.join("；")}` : ""}`);
    } catch (e) { handleError(e); } finally { setBusy(false); }
  }
  function addLink() {
    if (!active || !linkTarget || active.id === linkTarget) return;
    const target = nodeById.get(linkTarget);
    const targetPage = target?.kind === "pdf" ? Math.max(1, Math.floor(linkPage || 1)) : undefined;
    if (project.links.some(l => l.source === active.id && l.target === linkTarget && l.targetPage === targetPage)) { setNotice("这条关联已经存在。"); return; }
    updateProject({ links: [...project.links, { id: uid(), source: active.id, target: linkTarget, label: linkLabel.trim() || "引用", ...(targetPage ? { targetPage } : {}) }] });
    setLinkTarget(""); setLinkLabel(""); setNotice("关联已加入脑图。");
  }
  function removeNode() {
    if (!active || !window.confirm(`从工程中移除“${active.title}”？磁盘上的原文件仍会保留。`)) return;
    change(w => ({ ...w, assets: active.kind === "markdown" && Object.hasOwn(w.documents, active.id) ? { ...w.assets, [active.path]: new Blob([w.documents[active.id]], { type: "text/markdown;charset=utf-8" }) } : w.assets, project: { ...w.project, nodes: w.project.nodes.filter(n => n.id !== active.id).map(n => n.parentId === active.id ? { ...n, parentId: null } : n), links: w.project.links.filter(l => l.source !== active.id && l.target !== active.id) } })); setActiveId(null);
  }
  const navigateFile = useCallback((path: string, page?: number) => {
    const node = currentNodeByPath.current.get(path);
    if (node) selectNode(node.id, page);
    else setError(`工程中未找到 ${path}，请导入该文件。`);
  }, [selectNode]);
  const autoLayout = useCallback(() => {
    const positions = new Map<string, ProjectNode["position"]>();
    const pending = (childrenByParent.get(null) ?? []).map(node => ({ node, depth: 0 })).reverse();
    while (pending.length) {
      const { node, depth } = pending.pop()!;
      positions.set(node.id, { x: 56 + depth * 330, y: 56 + positions.size * 160 });
      const children = childrenByParent.get(node.id) ?? [];
      for (let index = children.length - 1; index >= 0; index--) pending.push({ node: children[index], depth: depth + 1 });
    }
    updateProject({ nodes: nodes.map(node => ({ ...node, position: positions.get(node.id) ?? node.position })) });
  }, [childrenByParent, nodes, updateProject]);

  desktopCommands.current = {
    new: () => { if (!busy) newProject(); },
    open: () => { if (!busy) void openFolder(); },
    save: () => { if (!busy) void save(); },
    saveAs: () => { if (!busy) void save(true); },
    export: () => { if (!busy) void exportArchive(); },
  };

  return <main className="app-shell" data-pane={mobilePane} data-appearance={chrome.dark ? "dark" : "light"}>
    <header className="app-header" onPointerMove={trackSheen}><div className="brand"><span className="brand-symbol"><Icon name="map" /></span><strong>枝间</strong><span className="brand-caption">文件思维地图</span></div><input className="project-title" aria-label="工程名称" value={project.title} disabled={busy} onChange={e => updateProject({ title: e.target.value })} onBlur={() => { if (!project.title.trim()) updateProject({ title: "未命名工程" }); }} /><div className="header-actions"><span className={`save-status ${dirty ? "unsaved" : ""}`}>{busy ? "处理中…" : dirty ? "未保存" : directoryName ? "已保存" : "本地工程"}</span><button disabled={busy} onClick={openFolder}><Icon name="folder" />打开文件夹</button><button className="primary" disabled={busy} onClick={() => save()}><Icon name="save" />保存</button></div></header>
    <nav className="workspace-bar" aria-label="工程操作" onPointerMove={trackSheen}>
      <SegmentedControl className="view-tabs" watch={project.view.mode}><button aria-pressed={project.view.mode === "map"} onClick={() => { updateProject({ view: { ...project.view, mode: "map" } }); setMobilePane("map"); }}><Icon name="map" />Map</button><button aria-pressed={project.view.mode === "linear"} onClick={() => { updateProject({ view: { ...project.view, mode: "linear" } }); setMobilePane("map"); }}><Icon name="file" />线性</button></SegmentedControl>
      <span className="workspace-location">{directoryName || "尚未连接文件夹"}</span>
      <div className="utility-actions"><button disabled={busy} onClick={newProject}>新工程</button><button disabled={busy} onClick={() => { if (discardConfirmed()) archiveInput.current?.click(); }}>打开 ZIP</button><button disabled={busy} onClick={() => save(true)}>另存为</button><button disabled={busy} onClick={exportArchive}><Icon name="download" />导出工程</button><button className="appearance-toggle" data-switched={chrome.appearanceSwitched ? "true" : undefined} aria-label="切换深浅外观" aria-pressed={chrome.dark} title={chrome.dark ? "切换为浅色" : "切换为深色"} onClick={chrome.toggleAppearance}><span className="appearance-icon" key={chrome.dark ? "sun" : "moon"}><Icon name={chrome.dark ? "sun" : "moon"} /></span></button></div>
    </nav>
    {(error || notice) && <div className={`message-bar ${error ? "error" : ""}`} role={error ? "alert" : "status"}><span>{error || notice}</span><button aria-label="关闭提示" onClick={() => { setError(""); setNotice(""); }}><Icon name="close" /></button></div>}
    <SegmentedControl as="nav" className="mobile-tabs" aria-label="工作区面板" watch={mobilePane}><button aria-pressed={mobilePane === "files"} onClick={() => setMobilePane("files")}>文件</button><button aria-pressed={mobilePane === "map"} onClick={() => setMobilePane("map")}>结构</button><button aria-pressed={mobilePane === "reader"} onClick={() => setMobilePane("reader")}>阅读 / 编辑</button></SegmentedControl>
    <div className="workspace-grid" style={chrome.gridStyle}>
      <aside className="file-sidebar" id="files-pane">
        <div className="panel-heading"><h2>工程文件</h2><span>{nodes.length}</span></div>
        <div className="file-actions"><button disabled={busy} onClick={() => addMarkdown()}><Icon name="plus" />新建笔记</button><button disabled={busy} onClick={() => importInput.current?.click()}>导入</button></div>
        <div className="file-search"><Icon name="search" /><input ref={searchInput} aria-label="搜索文件" placeholder="搜索文件…" value={search} onChange={e => setSearch(e.target.value)} />{search && <button type="button" className="file-search-clear" aria-label="清空搜索" onClick={() => { setSearch(""); searchInput.current?.focus(); }}><Icon name="close" /></button>}</div>
        <div className="file-list">{(["markdown", "pdf"] as const).map(kind => {
          const entries = filtered.filter(n => n.kind === kind);
          return <section key={kind}>
            <h3>{kind === "markdown" ? "Markdown" : "PDF 资料"}<span>{nodes.filter(n => n.kind === kind).length}</span></h3>
            {entries.map(n => <button className={`file-row ${activeId === n.id ? "active" : ""}`} key={n.id} onClick={() => selectNode(n.id)}>
              <span className={`file-type ${kind}`}>{kind === "markdown" ? "M↓" : "PDF"}</span><span className="file-label"><strong>{n.title}</strong><small>{fileName(n.path)}</small></span>
            </button>)}
            {entries.length === 0 && <p className="quiet-hint">{search ? "无匹配文件" : kind === "markdown" ? <>新建或导入 <span className="keep-together">.md 文件</span></> : <>导入 .pdf 作为<span className="keep-together">参考资料</span></>}</p>}
          </section>;
        })}</div>
        <div className="sidebar-footer"><p>JSON 保存<span className="keep-together">文件关系。</span></p></div>
        <PaneSeparator {...chrome.files} />
      </aside>
      <section className="map-panel" aria-label="文档结构"><div className="panel-heading"><h2>{project.view.mode === "map" ? "文件关系图" : "线性阅读"}</h2><span>{nodes.length} 个文件 · {project.links.length} 条关联</span></div>
        {nodes.length === 0 ? <div className="workspace-empty-scroll">
          <div className="workspace-empty">
            <h2><span className="keep-together">从一份</span><wbr /><span className="keep-together">文档开始</span></h2>
            <p>把写作笔记与 PDF 资料<span className="keep-together">连接起来。</span></p>
            <dl>
              <div><dt>Markdown 笔记</dt><dd>编辑正文，预览标题、链接和<span className="keep-together">图片。</span></dd></div>
              <div><dt>PDF 参考资料</dt><dd>阅读原文，将引用连接到具体<span className="keep-together">页码。</span></dd></div>
              <div><dt>Mindmap 工程</dt><dd>保存文件关系、层级和节点<span className="keep-together">位置。</span></dd></div>
            </dl>
            <div className="empty-actions"><button disabled={busy} className="primary" onClick={() => importInput.current?.click()}><Icon name="plus" />导入 Markdown / PDF</button><button disabled={busy} onClick={() => addMarkdown()}>新建空白笔记</button></div>
          </div>
        </div> : project.view.mode === "map" ? <MapCanvas key={workspaceSession} nodes={nodes} links={project.links} documents={workspace.documents}
          nodeById={nodeById} resolvedColorById={resolvedColorById} linkCountById={linkCountById} activeId={activeId} zoom={zoom} busy={busy}
          onSelectNode={selectNode} onCommitNodePosition={commitNodePosition} onCommitLinkLabelPosition={commitLinkLabelPosition} onZoom={changeZoom} onAutoLayout={autoLayout} /> : <div className="linear-content">
          {!nodes.some(n => n.kind === "markdown") && <p>尚无 Markdown 正文。在左侧新建笔记开始写作。</p>}
          {nodes.filter(n => n.kind === "markdown").map(n => <article key={n.id} className="linear-article">
            <button className="article-title" onClick={() => selectNode(n.id)}><h2>{n.title}</h2><span>编辑 ↗</span></button>
            <MarkdownPreview text={workspace.documents[n.id] || ""} path={n.path} assets={workspace.assets} citationIndex={citationIndex} onNavigate={navigateFile} />
            <div className="article-references">{outgoingById.get(n.id)?.map(l => <button key={l.id} onClick={() => selectNode(l.target, l.targetPage)}><Icon name="link" />{nodeById.get(l.target)?.title}{l.targetPage ? ` · p.${l.targetPage}` : ""}</button>)}</div>
            {n.annotations?.length ? <ArticleAnnotations key={workspaceSession} annotations={n.annotations} disabled={busy} onEdit={() => editAnnotations(n.id)} update={update => updateAnnotations(n.id, update)} /> : null}
          </article>)}
        </div>}
      </section>
      <aside className="document-panel" id="reader-pane" aria-label="文档阅读编辑区"><div className="panel-heading"><h2>{active ? active.kind === "pdf" ? "PDF 阅读" : "Markdown 编辑" : "阅读与编辑"}</h2>{active && <button aria-label="关闭当前文档" onClick={() => setActiveId(null)}><Icon name="close" /></button>}</div>{!active ? <div className="reader-empty"><Icon name="file" /><h2><span className="keep-together">选择</span><wbr /><span className="keep-together">一个文件</span></h2><p>点击脑图节点或文件列表，在这里<span className="keep-together">阅读和编辑。</span></p></div> : <>
          <div className="document-heading"><input aria-label="节点标题" value={active.title} disabled={busy} onChange={e => updateNode(active.id, { title: e.target.value })} /><span title={active.path}>{active.path}</span></div>
          {active.kind === "pdf" && <PDFBibliography node={active} />}
          <div className="reader-tabs"><SegmentedControl className="reader-segments" watch={`${inspectorTab}:${activeLinks.length}:${active.id}`}><button aria-pressed={inspectorTab === "content"} onClick={() => setInspectorTab("content")}>内容</button><button aria-pressed={inspectorTab === "relations"} onClick={() => setInspectorTab("relations")}><Icon name="link" />关联 · {activeLinks.length}</button></SegmentedControl>{inspectorTab === "content" && active.kind === "markdown" && <SegmentedControl className="reader-segments" watch={`${editorMode}:${active.id}`}><button aria-pressed={editorMode === "edit"} onClick={() => setEditorMode("edit")}>源码</button><button aria-pressed={editorMode === "preview"} onClick={() => setEditorMode("preview")}>预览</button></SegmentedControl>}</div>
          {inspectorTab === "content" ? <>
            <div className="document-content">{active.kind === "pdf" ? <PDFReader key={workspaceSession} file={workspace.assets[active.path]} page={active.page} onPageChange={updateActivePage} /> : editorMode === "edit" ? <textarea key={active.id} ref={markdownEditor} className="markdown-editor" aria-label="Markdown 正文" value={workspace.documents[active.id] || ""} disabled={busy || !Object.hasOwn(workspace.documents, active.id)} placeholder={"# 标题\n\n在这里写作，也可以用 Markdown 链接引用其他文件。"} spellCheck={false} onChange={e => change(w => ({ ...w, documents: { ...w.documents, [active.id]: e.target.value } }))} /> : <div ref={markdownPreview} className="markdown-preview-wrap"><MarkdownPreview text={workspace.documents[active.id] || ""} path={active.path} assets={workspace.assets} citationIndex={citationIndex} onNavigate={navigateFile} /></div>}</div>
            <AnnotationsPanel key={`${workspaceSession}:${active.id}`} node={active} disabled={busy} expanded={annotationDrawer === active.id} onExpandedChange={expanded => {
              if (expanded) {
                dismissedDrawersRef.current.delete(active.id);
                setAnnotationDrawer(active.id);
              } else {
                dismissedDrawersRef.current.add(active.id);
                setAnnotationDrawer(null);
              }
            }} getQuote={selectedQuote} update={update => updateAnnotations(active.id, update)} onJump={page => updateNode(active.id, { page })} toggleRef={annotationToggle} />
          </> : <div className="relations-panel">
            <section><h3>层级与颜色</h3><label>父节点<select aria-label="父节点" value={active.parentId || ""} onChange={e => updateNode(active.id, { parentId: e.target.value || null })}><option value="">无 · 根节点</option>{nodes.filter(n => !excludedParentIds.has(n.id)).map(n => <option key={n.id} value={n.id}>{n.title}</option>)}</select></label><div className="color-row"><span>分支颜色</span><button className={!active.color ? "selected" : ""} onClick={() => updateNode(active.id, { color: null })}>继承</button>{palette.map(c => <button key={c} aria-label={`分支颜色 ${c}`} aria-pressed={active.color === c} className="color-swatch" style={{ backgroundColor: c }} onClick={() => updateNode(active.id, { color: c })} />)}</div><p className="field-hint">子节点继承颜色，设置后可独立覆盖。</p><button className="full-button" onClick={() => addMarkdown(active.id)}><Icon name="plus" />添加子笔记</button></section>
            <section><h3>连接资料</h3><label>目标文件<select aria-label="关联目标" value={linkTarget} onChange={e => { setLinkTarget(e.target.value); setLinkPage(nodeById.get(e.target.value)?.page || 1); }}><option value="">选择 Markdown 或 PDF</option>{nodes.filter(n => n.id !== active.id).map(n => <option key={n.id} value={n.id}>{n.kind === "pdf" ? "PDF" : "MD"} · {n.title}</option>)}</select></label>{nodeById.get(linkTarget)?.kind === "pdf" && <label>引用页码<input aria-label="引用页码" type="number" min="1" value={linkPage} onChange={e => setLinkPage(Number(e.target.value))} /></label>}<label>关系名称<input aria-label="关系名称" placeholder="例如：参考、依据、待核对" value={linkLabel} onChange={e => setLinkLabel(e.target.value)} /></label><button className="primary full-button" disabled={!linkTarget || busy} onClick={addLink}><Icon name="link" />建立关联</button></section>
            <section><h3>已连接 · {activeLinks.length}</h3>{activeLinks.length === 0 && <p className="field-hint">还没有关联。</p>}{activeLinks.map(l => { const outgoing = l.source === active.id, target = nodeById.get(outgoing ? l.target : l.source)!; return <div className="relation-row" key={l.id}><button onClick={() => selectNode(target.id, outgoing ? l.targetPage : undefined)}><strong>{target.title}</strong><span>{outgoing ? "引用 →" : "← 被引用"} {l.label}{l.targetPage ? ` · p.${l.targetPage}` : ""}</span></button><button aria-label={`删除关联 ${l.label}`} onClick={() => updateProject({ links: project.links.filter(x => x.id !== l.id) })}><Icon name="close" /></button></div>; })}</section><section><label>文档旁注<textarea aria-label="文档旁注" value={active.note} onChange={e => updateNode(active.id, { note: e.target.value })} placeholder="记录这份资料的用途或阅读线索…" /></label></section><button className="danger-text" onClick={removeNode}>从工程移除此节点</button>
          </div>}
          <div className="reader-footer">
            <div className="reader-footer-meta">
              {active.kind === "markdown" ? <span className="keep-together">{(workspace.documents[active.id] || "").length} 字符</span> : <span>PDF · <span className="keep-together">第 {active.page} 页</span></span>}
              {active.annotations?.length ? <span className="keep-together">{active.annotations.length} 条批注</span> : null}
            </div>
            <button onClick={() => setInspectorTab(inspectorTab === "relations" ? "content" : "relations")}>{inspectorTab === "relations" ? "返回文档" : "连接资料"}<Icon name="arrow" /></button>
          </div>
        </>}
        <PaneSeparator {...chrome.reader} />
      </aside>
    </div>
    <input ref={importInput} type="file" accept=".md,.markdown,.pdf,.png,.jpg,.jpeg,.webp,.gif" multiple hidden aria-label="导入文件" onChange={e => { void importFiles(e.target.files); e.target.value = ""; }} />
    <input ref={folderInput} type="file" multiple hidden aria-label="导入工作区文件夹" {...{ webkitdirectory: "" }} onChange={e => { void openFolderFiles(e.target.files); e.target.value = ""; }} />
    <input ref={archiveInput} type="file" accept=".zip" hidden aria-label="打开工程 ZIP" onChange={e => { void openArchive(e.target.files?.[0]); e.target.value = ""; }} />
  </main>;
}
