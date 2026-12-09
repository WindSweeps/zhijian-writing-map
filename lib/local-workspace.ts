import { loadWorkspace, safePath, validateProject, workspaceFileContents, type Workspace } from "./workspace.ts";

const endpoint = "/__local-workspace__";
const manifestPath = "workspace.json";
type FileContents = Map<string, string | Blob>;

export type LocalWorkspaceConnection = {
  name: string;
  synced: FileContents;
  expectedHashes: Record<string, string | null>;
};

export class LocalWorkspaceConflict extends Error {
  readonly conflicts: string[];

  constructor(message: string, conflicts: string[]) {
    super(message);
    this.conflicts = conflicts;
  }
}

async function checkedResponse(response: Response) {
  if (response.ok) return response;
  const detail = response.headers.get("content-type")?.includes("application/json") ? (await response.json()).error : undefined;
  throw new Error(detail || `本地工作区请求失败（HTTP ${response.status}）`);
}

export async function openLocalWorkspace(signal: AbortSignal) {
  const manifest = await checkedResponse(await fetch(`${endpoint}/manifest`, { signal }));
  const listing: { name: string; files: { path: string; sha256: string }[] } = await manifest.json();
  const files = new Map<string, Blob>();
  const expectedHashes: LocalWorkspaceConnection["expectedHashes"] = Object.create(null);
  for (let start = 0; start < listing.files.length; start += 6) {
    const batch = await Promise.all(listing.files.slice(start, start + 6).map(async (entry) => {
      const path = safePath(entry.path);
      const url = path.split("/").map(encodeURIComponent).join("/");
      const response = await checkedResponse(await fetch(`${endpoint}/files/${url}`, { signal }));
      const blob = await response.blob();
      const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
      const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      if (hash !== entry.sha256) throw new Error(`打开期间磁盘文件已变更，请重新打开工程：${path}`);
      return [path, blob, hash] as const;
    }));
    for (const [path, blob, hash] of batch) {
      files.set(path, blob);
      expectedHashes[path] = hash;
    }
  }

  const workspace = await loadWorkspace(files, listing.name);
  const synced: FileContents = new Map(Object.entries(workspace.assets));
  for (const node of workspace.project.nodes) {
    if (node.kind === "markdown" && files.has(node.path) && Object.hasOwn(workspace.documents, node.id)) {
      synced.set(node.path, workspace.documents[node.id]);
    }
  }
  const originalManifest = files.get(manifestPath);
  if (originalManifest) {
    const text = await originalManifest.text();
    const project = JSON.parse(text);
    // Compare v2 changes against the validated, serialized manifest so an unchanged manifest is skipped and its disk formatting is preserved.
    synced.set(manifestPath, project.version === 2 ? `${JSON.stringify(validateProject(project), null, 2)}\n` : text);
  }
  return { workspace, connection: { name: listing.name, synced, expectedHashes }, dirty: !originalManifest };
}

async function encodeFile(path: string, contents: string | Blob) {
  if (typeof contents === "string") return { path, encoding: "utf8", data: contents };
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const url = reader.result as string;
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.readAsDataURL(contents);
  });
  return { path, encoding: "base64", data };
}

export async function saveLocalWorkspace(workspace: Workspace, connection: LocalWorkspaceConnection) {
  const current = workspaceFileContents(workspace);
  const files = [];
  for (const [path, contents] of current) {
    if (connection.synced.get(path) !== contents) files.push(await encodeFile(path, contents));
  }
  if (files.length) {
    const expectedHashes = Object.fromEntries(files.map(({ path }) => [path, connection.expectedHashes[path] ?? null]));
    const response = await fetch(`${endpoint}/save`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ files, expectedHashes }),
    });
    if (response.status === 409) {
      const { error, conflicts } = await response.json();
      throw new LocalWorkspaceConflict(error, conflicts);
    }
    const { hashes }: { hashes: Record<string, string> } = await (await checkedResponse(response)).json();
    Object.assign(connection.expectedHashes, hashes);
  }
  connection.synced = current;
}
