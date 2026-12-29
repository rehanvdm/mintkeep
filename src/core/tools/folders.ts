// Which folders of the Mac a command sees: the project of the current folder, and the files that its arguments name.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Folders of the Mac that the VM has no folder of its own for. The kernel rule (sandbox/tool.aa) lets no program start
 * from them, so a new one here needs a new rule there.
 */
const SHARED = /^\/(Users|Volumes|private|Applications|Library|nix|opt)\/[^/]/;
/** The VM's own folder. */
const OWN = /^\/opt\/tools(\/|$)/;

export const canShare = (path: string) => SHARED.test(path) && !OWN.test(path) && !path.split("/").includes("..");

/** The folder with the .git, so that a command in a subfolder finds its repository. */
export function projectRoot(cwd: string, exists: (p: string) => boolean = existsSync): string {
  for (let d = cwd; canShare(d); d = dirname(d)) if (exists(join(d, ".git"))) return d;
  return cwd;
}

/** Without the paths that are inside another one. */
export function sharedFolders(cwd: string, named: string[], exists?: (p: string) => boolean): string[] {
  const all = [...new Set([projectRoot(cwd, exists), ...named])].filter(canShare).sort((a, b) => a.length - b.length);
  return all.filter((p, i) => !all.slice(0, i).some((outer) => p.startsWith(outer + "/")));
}
