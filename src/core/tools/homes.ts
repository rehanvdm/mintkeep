// Each CLI keeps its own settings folder (`doppler setup`, `gh config set`). It lives in the VM's memory, and here as one
// encrypted file per CLI, because a CLI can also save a login in it.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ToolId } from "../../shared/tools";
import { writeFileAtomic } from "../awsConfig/write";

const NONCE = 12;
const TAG = 16;

export const newHomeKey = () => randomBytes(32).toString("hex");

/** The name is part of the check, so one CLI's file can't be put in the place of another's. */
export function sealHome(key: Buffer, tool: string, data: Uint8Array): Buffer {
  const nonce = randomBytes(NONCE);
  const c = createCipheriv("aes-256-gcm", key, nonce).setAAD(Buffer.from(tool));
  return Buffer.concat([nonce, c.update(data), c.final(), c.getAuthTag()]);
}

/** undefined when the file was changed or belongs to another vault. */
export function openHome(key: Buffer, tool: string, file: Buffer): Buffer | undefined {
  if (file.length < NONCE + TAG) return undefined;
  try {
    const d = createDecipheriv("aes-256-gcm", key, file.subarray(0, NONCE)).setAAD(Buffer.from(tool));
    d.setAuthTag(file.subarray(file.length - TAG));
    return Buffer.concat([d.update(file.subarray(NONCE, file.length - TAG)), d.final()]);
  } catch {
    return undefined;
  }
}

export function createHomes(dir: string) {
  const path = (tool: ToolId) => join(dir, `${tool}.home`);
  return {
    async load(key: Buffer, tool: ToolId): Promise<Buffer | undefined> {
      const file = await readFile(path(tool)).catch(() => undefined);
      return file && openHome(key, tool, file);
    },
    async save(key: Buffer, tool: ToolId, data: Uint8Array): Promise<void> {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeFileAtomic(path(tool), sealHome(key, tool, data), 0o600);
    },
    /** Its settings go with the login. */
    remove: (tool: ToolId) => rm(path(tool), { force: true }),
    removeAll: () => rm(dir, { recursive: true, force: true }),
  };
}

export type Homes = ReturnType<typeof createHomes>;
