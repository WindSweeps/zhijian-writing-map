/** Package the local macOS demo outside File Provider-managed project folders.
 * Run after desktop:build. Builds and logs stay in a fresh system temporary folder
 * for inspection; only verified DMG/ZIP/blockmap files are copied into release/.
 * A successful exit requires app signature, DMG and ZIP checks and copy hashes.
 * This local ad-hoc workflow does not publish, notarize, or remove file quarantine.
 */
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") throw new Error("The macOS installer must be built on a Mac.");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const builder = require.resolve("electron-builder/cli.js");
const { version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const staging = await mkdtemp(path.join(tmpdir(), "zhijian-macos-"));
const output = path.join(staging, "output");
const app = path.join(output, "mac-arm64", "Zhijian.app");
const executable = path.join(app, "Contents", "MacOS", "Zhijian");
const release = path.join(root, "release");
const logPath = path.join(staging, "build.log");
const log = createWriteStream(logPath, { flags: "wx" });
const environment = { ...process.env };
// This command is intentionally local/ad-hoc: do not import certificates from
// unrelated CI variables or ask electron-builder to discover signing identities.
for (const key of Object.keys(environment)) if (key.startsWith("CSC_")) delete environment[key];
environment.CSC_IDENTITY_AUTO_DISCOVERY = "false";
environment.PATH = [path.join(root, "node_modules", ".bin"), path.dirname(process.execPath), environment.PATH || ""].join(path.delimiter);

function message(text) { console.log(text); log.write(`${text}\n`); }

async function run(command, args) {
  message(`Running: ${command} ${args.map(value => JSON.stringify(value)).join(" ")}`);
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, env: environment, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", chunk => { process.stdout.write(chunk); log.write(chunk); });
    child.stderr.on("data", chunk => { process.stderr.write(chunk); log.write(chunk); });
    child.on("error", reject);
    child.on("close", (code, signal) => code === 0 ? resolve() : reject(new Error(`${path.basename(command)} failed (${signal || `exit ${code}`}).`)));
  });
}

async function digest(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

try {
  message(`Build staging and logs are retained at: ${staging}`);
  await run(process.execPath, [builder, "--config", path.join(root, "desktop", "electron-builder.yml"), `--config.directories.output=${output}`, "--mac", "--arm64", "--publish", "never"]);
  await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]);
  const prefix = `Zhijian-${version}-mac-arm64`;
  const dmgName = `${prefix}.dmg`;
  const zipName = `${prefix}.zip`;
  const allowlist = new Set([dmgName, zipName, `${dmgName}.blockmap`, `${zipName}.blockmap`]);
  const artifacts = (await readdir(output, { withFileTypes: true })).filter(entry => entry.isFile() && allowlist.has(entry.name)).map(entry => entry.name);
  if (!artifacts.includes(dmgName) || !artifacts.includes(zipName)) throw new Error("Packaging did not produce both the expected DMG and ZIP.");
  await run("/usr/bin/hdiutil", ["verify", path.join(output, dmgName)]);
  await run("/usr/bin/unzip", ["-tq", path.join(output, zipName)]);

  await mkdir(release, { recursive: true });
  for (const name of artifacts) {
    const source = path.join(output, name);
    const destination = path.join(release, name);
    const partial = path.join(release, `.${name}.${randomUUID()}.partial`);
    try {
      await copyFile(source, partial);
      if (await digest(source) !== await digest(partial)) throw new Error(`Copy checksum mismatch: ${name}`);
      await rename(partial, destination);
    } catch (error) {
      await rm(partial, { force: true });
      throw error;
    }
    message(`Verified installer: ${destination}`);
  }
  message(`Verified app retained for QA: ${app}`);
  message(`PACKAGED_APP_EXECUTABLE=${JSON.stringify(executable)} npm run test:desktop`);
  message(`Build log: ${logPath}`);
} catch (error) {
  message(`Packaging failed: ${error instanceof Error ? error.message : String(error)}`);
  message(`Staging and diagnostics retained at: ${staging}`);
  process.exitCode = 1;
} finally {
  await new Promise(resolve => log.end(resolve));
}
