import type { APIRoute } from "astro";
import { docsMarkdown } from "@/lib/markdown";

export const getStaticPaths = async () => (await docsMarkdown()).map(({ slug, text }) => ({ params: { slug }, props: { text } }));

export const GET: APIRoute = ({ props }) => new Response(props.text, { headers: { "Content-Type": "text/markdown; charset=utf-8" } });
