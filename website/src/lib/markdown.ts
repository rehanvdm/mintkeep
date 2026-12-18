import { getCollection } from "astro:content";
import { SITE } from "./site";

/** The docs pages as Markdown, for agents. The links between the pages go to the Markdown copies too. */
export async function docsMarkdown() {
  const docs = await getCollection("docs");
  return docs.map(({ id, data, body = "" }) => ({
    slug: id.replace(/^docs\//, ""),
    title: data.title,
    description: data.description,
    url: `${SITE}/${id}.md`,
    text: `# ${data.title}\n\n${data.description}\n\n${body
      .replace(/\]\(\/docs\/([\w-]+)\/(#[^)]*)?\)/g, (_, page: string, hash = "") => `](${SITE}/docs/${page}.md${hash})`)
      .replace(/\]\(\//g, `](${SITE}/`)}\n`,
  }));
}
