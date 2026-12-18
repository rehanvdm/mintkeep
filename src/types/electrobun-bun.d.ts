// Typecheck shim for the subset of "electrobun/bun" (v2.0) that src/bun and electrobun.config.ts use.
// See tsconfig.typecheck.json for why. Keep in sync with .hutch/devkit/api/sdks/main when upgrading.
import type { ElectrobunRPCConfig, ElectrobunRPCSchema } from "electrobun/view";

export type { ElectrobunConfig } from "../../.hutch/devkit/api/config/ElectrobunConfig";

export interface RPCWithTransport {
  setTransport(transport: unknown): void;
}

export type RPCSend<Schema extends ElectrobunRPCSchema> = {
  [K in keyof Schema["webview"]["messages"]]: (payload: Schema["webview"]["messages"][K]) => void;
};

export declare const BrowserView: {
  defineRPC<Schema extends ElectrobunRPCSchema>(config: ElectrobunRPCConfig<Schema, "bun">): RPCWithTransport & { send: RPCSend<Schema> };
};

export interface WindowOptions {
  title: string;
  url: string | null;
  html: string | null;
  frame: { x: number; y: number; width: number; height: number };
  titleBarStyle: "hidden" | "hiddenInset" | "default";
  rpc: RPCWithTransport;
  hidden: boolean;
}

export declare class BrowserWindow {
  constructor(options?: Partial<WindowOptions>);
  id: number;
  /** e.g. "close" (the window is gone), "focus". */
  on(name: string, handler: (event: ElectrobunEvent<{ id: number }>) => void): void;
  show(): void;
  hide(): void;
  /** focus() is deprecated. */
  activate(): void;
  focus(): void;
  setTitle(title: string): void;
  close(): void;
  /** The NSWindow on macOS. */
  readonly ptr: number | null;
  readonly webview: { readonly ptr: number | null } | undefined;
}

export interface ElectrobunEvent<T> {
  name: string;
  data: T;
}

export type MenuItemConfig =
  | { type: "divider" | "separator" }
  | { type: "normal"; label: string; tooltip?: string; action?: string; data?: unknown; submenu?: MenuItemConfig[]; enabled?: boolean; checked?: boolean; hidden?: boolean };

export type ApplicationMenuItemConfig =
  | { type: "divider" | "separator" }
  | { type?: "normal"; label?: string; action?: string; role?: string; data?: unknown; submenu?: ApplicationMenuItemConfig[]; enabled?: boolean; accelerator?: string };

type MenuClick = ElectrobunEvent<{ id?: number; action: string; data?: unknown }>;

export declare class Tray {
  constructor(options?: { title?: string; image?: string; template?: boolean; width?: number; height?: number });
  /** false when the platform has no tray (creation failed). */
  visible: boolean;
  setMenu(menu: MenuItemConfig[]): void;
  on(name: "tray-clicked", handler: (event: MenuClick) => void): void;
  remove(): void;
}

export declare const ApplicationMenu: {
  setApplicationMenu(menu: ApplicationMenuItemConfig[]): void;
  on(name: "application-menu-clicked", handler: (event: MenuClick) => void): void;
};

export declare const GlobalShortcut: {
  /** false when it couldn't be registered (another app has it, or no native support). */
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): boolean;
  unregisterAll(): void;
};

export interface UpdateCheck {
  version: string;
  hash: string;
  updateAvailable: boolean;
  updateReady: boolean;
  error: string;
}

export declare const Updater: {
  /** From the app's Resources/version.json (written by the build). */
  getLocalInfo(): Promise<{ version: string; hash: string; baseUrl: string; channel: string; name: string; identifier: string }>;
  checkForUpdate(): Promise<UpdateCheck>;
  downloadUpdate(): Promise<void>;
  updateInfo(): UpdateCheck | undefined;
  applyUpdate(): Promise<void>;
};

declare const Electrobun: {
  /** App-wide events, e.g. "reopen" (macOS dock icon clicked with no window open). */
  events: { on(name: string, handler: (event: ElectrobunEvent<unknown>) => void): void };
};
export default Electrobun;

/** macOS only; elsewhere the calls return false. */
export declare const Dock: {
  /** "" removes the badge. */
  setBadge(label: string): boolean;
};

export declare const Utils: {
  openExternal(url: string): boolean;
  showNotification(options: { title: string; body?: string; subtitle?: string; silent?: boolean }): void;
  quit(): void;
  clipboardWriteText(text: string): void;
  clipboardReadText(): string | null;
  /** Paths are joined by "," natively, so a comma in a path splits it. */
  openFileDialog(opts?: {
    startingFolder?: string;
    allowedFileTypes?: string;
    canChooseFiles?: boolean;
    canChooseDirectory?: boolean;
    allowsMultipleSelection?: boolean;
  }): Promise<string[]>;
  openPath(path: string): boolean;
  readonly paths: { readonly home: string; readonly appData: string; readonly config: string };
};
