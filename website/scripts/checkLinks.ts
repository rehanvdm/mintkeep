// After a build: every local file and #section the pages and the docs point at must exist.
import { existsSync, readdirSync, readFileSync } from "node:fs";

const fileFor = (path: string) => `dist${path}${path.endsWith("/") ? "index.html" : ""}`;
const pages = ["/", "/download/", ...readdirSync("dist/docs", { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => `/docs/${d.name}/`)];

const bad: string[] = [];
for (const page of pages) {
  const html = readFileSync(fileFor(page), "utf8");
  for (const [, link] of html.matchAll(/\s(?:href|src|poster|component-url|renderer-url)="([/#][^"]*)"/g)) {
    const [path, hash] = link!.split("#") as [string, string | undefined];
    const target = path ? fileFor(path.split("?")[0]!) : fileFor(page);
    if (path && path !== "/" && !existsSync(target) && !existsSync(`dist${path}`)) bad.push(`${page} → ${link}`);
    else if (hash && existsSync(target) && !readFileSync(target, "utf8").includes(`id="${hash}"`)) bad.push(`${page} → ${link}`);
  }
}
// The Markdown copies for agents: their links are absolute.
for (const file of ["llms.txt", ...readdirSync("dist/docs").filter((f) => f.endsWith(".md")).map((f) => `docs/${f}`)]) {
  for (const [, path] of readFileSync(`dist/${file}`, "utf8").matchAll(/\]\((?:https:\/\/mintkeep\.dev)?(\/[^)#]*)/g)) {
    if (!existsSync(fileFor(path!))) bad.push(`/${file} → ${path}`);
  }
}
if (!existsSync("dist/demo/index.html")) bad.push("/demo/index.html");
if (bad.length) {
  console.error(`Broken links:\n${bad.join("\n")}`);
  process.exit(1);
}
