export const SITE = "https://mintkeep.dev";
const REPO = "rehanvdm/mintkeep";
export const GITHUB = `https://github.com/${REPO}`;
export const GITHUB_API = `https://api.github.com/repos/${REPO}`;
export const RELEASES = `${GITHUB}/releases`;
/** The file names have no version in them (docs/RELEASING.md). */
export const latest = (file: string) => `${GITHUB}/releases/latest/download/${file}`;
