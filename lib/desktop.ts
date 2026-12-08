/** Narrow, sandbox-safe bridge supplied only by the packaged desktop application. */
export type DesktopCommand = "new" | "open" | "save" | "saveAs" | "export";
export type DesktopFolder = { token: string; name: string };
export type DesktopFile = { path: string; data: Uint8Array };

export type DesktopBridge = {
  platform: "darwin";
  openFolder(): Promise<(DesktopFolder & { files: DesktopFile[] }) | null>;
  chooseSaveFolder(): Promise<(DesktopFolder & { hasFiles: boolean }) | null>;
  saveFolder(token: string, files: DesktopFile[]): Promise<void>;
  exportArchive(name: string, data: Uint8Array): Promise<boolean>;
  onCommand(callback: (command: DesktopCommand) => void): () => void;
};

declare global {
  interface Window { zhijianDesktop?: DesktopBridge }
}
