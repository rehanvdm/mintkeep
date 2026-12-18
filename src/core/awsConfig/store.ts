// Writes refuse to overwrite someone else's change.
import type { ConfigErrorCode, FailureOf } from "../../shared/types";
import type { AwsFileStore } from "../profileActions";
import { readAwsFiles, type AwsPaths } from "./load";
import { parseProfiles, type ParsedProfiles } from "./profiles";
import type { ConfigEdit, ConfigWriter } from "./write";

class FileChangedError extends Error {}

const errorCode = (err: unknown) => (err as NodeJS.ErrnoException).code ?? (err as Error).message;

export function createAwsStore(paths: () => Promise<AwsPaths>, writer: ConfigWriter) {
  const read = async () => readAwsFiles(await paths());

  /** Config first. A failed credentials write puts the config back. */
  const write: AwsFileStore["write"] = async (before, after) => {
    const { configFile, credentialsFile } = await paths();
    const put = (path: string, from: string, to: string) =>
      from === to
        ? Promise.resolve()
        : writer.update(path, (current) => {
            if (current !== from) throw new FileChangedError();
            return { text: to, result: undefined };
          });
    const failure = (path: string, err: unknown) => ({
      ok: false as const,
      code: "write_failed" as const,
      message: err instanceof FileChangedError ? `${path} changed while saving. Try again.` : `Couldn't save ${path} (${errorCode(err)}).`,
    });
    try {
      await put(configFile, before.configText, after.config);
    } catch (err) {
      return failure(configFile, err);
    }
    try {
      await put(credentialsFile, before.credentialsText, after.credentials);
    } catch (err) {
      await put(configFile, after.config, before.configText).catch(() => undefined);
      return failure(credentialsFile, err);
    }
    return undefined;
  };

  async function editConfig<R>(plan: (text: string, parsed: ParsedProfiles) => ConfigEdit<R>): Promise<R | FailureOf<ConfigErrorCode>> {
    const resolved = await paths();
    const { credentialsText } = await readAwsFiles(resolved);
    try {
      return await writer.update(resolved.configFile, (text) => plan(text, parseProfiles(text, credentialsText)));
    } catch (err) {
      return { ok: false, code: "write_failed", message: `Couldn't save ${resolved.configFile} (${errorCode(err)}).` };
    }
  }

  return { read, write, editConfig };
}
