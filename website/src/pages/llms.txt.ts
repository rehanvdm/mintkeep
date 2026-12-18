import type { APIRoute } from "astro";
import { docsMarkdown } from "@/lib/markdown";
import { GITHUB, SITE } from "@/lib/site";

export const GET: APIRoute = async () => {
  const docs = (await docsMarkdown()).map((d) => `- [${d.title}](${d.url}): ${d.description}`);
  return new Response(`# MintKeep

> MintKeep is a free and open source desktop app for AWS profiles, for macOS, Windows and Linux. It keeps access keys and SSO sign-ins in an encrypted vault. The AWS CLI and SDKs get temporary credentials from it. Coding agents ask the user first, and get credentials for only what the user approves.

To use AWS through MintKeep as an agent, read Agents first, then the CLI and MCP reference.

## Docs

${docs.join("\n")}

## Links

- [Download](${SITE}/download/): The installers and install steps for each system.
- [Source code](${GITHUB}): The GitHub repository.
`);
};
