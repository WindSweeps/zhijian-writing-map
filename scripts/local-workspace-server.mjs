import { constants as bufferConstants } from "node:buffer";
import { once } from "node:events";
import { createServer } from "node:http";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import folderStore from "../desktop/files.cjs";

const { createFolderStore, safeRelativePath } = folderStore;
const api = "/__local-workspace__";
const ignored = new Set([".git", "node_modules", ".next", ".ds_store"]);
const temporaryFile = /^\.zhijian-.*\.tmp$/i;
const visiblePath = (relative) => !relative.split("/").some(part => ignored.has(part.toLowerCase()) || temporaryFile.test(part));
const mimeTypes = new Map(Object.entries({
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".txt": "text/plain; charset=utf-8",
  ".pdf": "application/pdf",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpeg": "image/jpeg", ".jpg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif",
  ".wasm": "application/wasm", ".ttf": "font/ttf", ".woff2": "font/woff2", ".woff": "font/woff", ".bcmap": "application/octet-stream", ".pfb": "application/x-font-type1",
}));

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function workspacePath(value) {
  const relative = safeRelativePath(value);
  if (/\p{Cc}/u.test(relative) || !visiblePath(relative)) {
    throw new Error(`工程路径不可访问：${relative}`);
  }
  return relative;
}

function decodedPath(value) {
  try {
    return workspacePath(decodeURIComponent(value));
  } catch {
    throw new HttpError(400, "工程文件路径不安全");
  }
}

function send(response, status, type, data, head = false) {
  response.writeHead(status, {
    "Content-Type": type,
    "Content-Length": Buffer.byteLength(data),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
  });
  response.end(head ? undefined : data);
}

function json(response, status, value) {
  send(response, status, "application/json; charset=utf-8", JSON.stringify(value));
}

async function readChanges(request) {
  if (request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    throw new HttpError(415, "保存请求必须使用 application/json");
  }
  let length = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > bufferConstants.MAX_STRING_LENGTH) throw new HttpError(413, "保存请求超过可读取大小");
    chunks.push(chunk);
  }
  try {
    const { files, expectedHashes } = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    if (!Array.isArray(files)) throw new Error("保存请求缺少文件列表");
    if (!expectedHashes || typeof expectedHashes !== "object" || Array.isArray(expectedHashes)) throw new Error("保存请求缺少文件版本");
    const changes = files.map(file => {
      const { path, encoding, data } = file;
      const relative = workspacePath(path);
      const hash = expectedHashes[relative];
      if (!Object.hasOwn(expectedHashes, relative) || hash !== null && (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash))) {
        throw new Error(`文件版本无效：${relative}`);
      }
      if (typeof data !== "string" || (encoding !== "utf8" && encoding !== "base64")) throw new Error("保存文件的编码或内容无效");
      const bytes = Buffer.from(data, encoding);
      if (encoding === "base64" && bytes.toString("base64") !== data) throw new Error("保存文件的 Base64 内容无效");
      return { path: relative, data: bytes };
    });
    return { files: changes, expectedHashes };
  } catch (error) {
    throw new HttpError(400, error.message);
  }
}

export async function createLocalWorkspaceServer(workspace, staticRoot = fileURLToPath(new URL("../out", import.meta.url))) {
  const folders = createFolderStore();
  const owner = Symbol("local workspace preview");
  const grant = await folders.authorize(owner, resolve(workspace));
  const site = await folders.authorize(owner, resolve(staticRoot));
  const server = createServer(async (request, response) => {
    try {
      const { port } = server.address();
      const host = request.headers.host?.toLowerCase();
      const hosts = ["127.0.0.1", "localhost"].map(name => port === 80 ? name : `${name}:${port}`);
      if (!hosts.includes(host)) throw new HttpError(403, "仅允许本机访问");
      const raw = request.url?.split("?", 1)[0];
      if (!raw?.startsWith("/") || raw.startsWith("//")) throw new HttpError(400, "请求路径无效");
      const origin = request.headers.origin;
      if (raw === api || raw.startsWith(`${api}/`)) {
        if ((origin && origin !== `http://${host}`) || request.headers["sec-fetch-site"] === "cross-site") {
          throw new HttpError(403, "本地工作区接口只接受同源请求");
        }
        if (request.method === "GET" && raw === `${api}/manifest`) {
          const files = await folders.list(owner, grant.token, { hashes: true, include: visiblePath });
          for (const file of files) workspacePath(file.path);
          json(response, 200, { name: grant.name, files });
          return;
        }
        if (request.method === "GET" && raw.startsWith(`${api}/files/`)) {
          const relative = decodedPath(raw.slice(`${api}/files/`.length));
          const data = await folders.readFile(owner, grant.token, relative);
          // Workspace bytes are fetched as Blobs. Preserve raster and PDF types for local viewers.
          const suffix = extname(relative).toLowerCase();
          const type = mimeTypes.get(suffix);
          send(response, 200, type && (suffix === ".pdf" || type.startsWith("image/") && suffix !== ".svg") ? type : "application/octet-stream", data);
          return;
        }
        if (request.method === "PUT" && raw === `${api}/save`) {
          const { files, expectedHashes } = await readChanges(request);
          const result = files.length
            ? await folders.save(owner, grant.token, files, { incremental: true, expectedHashes })
            : { saved: [], hashes: {} };
          if (result.conflicts) {
            json(response, 409, { error: "磁盘文件已变更，当前草稿已保留", conflicts: result.conflicts });
          } else {
            json(response, 200, result);
          }
          return;
        }
        throw new HttpError(404, "本地工作区接口不存在");
      }
      if (request.method !== "GET" && request.method !== "HEAD") throw new HttpError(405, "静态资源仅支持读取");
      const relative = decodedPath(raw.slice(1) + (raw.endsWith("/") ? "index.html" : ""));
      const data = await folders.readFile(owner, site.token, relative);
      send(response, 200, mimeTypes.get(extname(relative).toLowerCase()) || "application/octet-stream", data, request.method === "HEAD");
    } catch (error) {
      if (response.destroyed) return;
      const status = error.status ?? (error.code === "ENOENT" ? 404 : error.code ? 500 : 400);
      const message = status === 500 ? "本地文件操作失败" : status === 404 && error.code === "ENOENT" ? "文件不存在" : error.message;
      if (status === 500) console.error(error);
      json(response, status, { error: message });
    }
  });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { workspace: { type: "string" }, port: { type: "string" } } });
  const workspace = values.workspace ?? process.env.ZHIJIAN_WORKSPACE_DIR;
  const port = values.port ?? process.env.PORT ?? "4173";
  if (!workspace) throw new Error("请通过 --workspace 或 ZHIJIAN_WORKSPACE_DIR 指定本地工作区文件夹");
  if (!/^\d+$/.test(port) || Number(port) > 65535) throw new Error("端口必须是 0 至 65535 的整数");
  const server = await createLocalWorkspaceServer(workspace);
  await once(server.listen(Number(port), "127.0.0.1"), "listening");
  console.log(`枝间 · http://127.0.0.1:${server.address().port}/?localWorkspace=1`);
}
