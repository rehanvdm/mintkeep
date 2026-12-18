import { serviceForPath, type ConsoleService } from "./consoleServices";

export interface PartitionEndpoints {
  /** e.g. "AWS GovCloud (US)". */
  name: string;
  signin: string;
  consoleHost: string;
  /** Where STS is called when the profile has no region of its own. */
  defaultRegion: string;
}

export const PARTITIONS: Record<string, PartitionEndpoints> = {
  aws: { name: "AWS", signin: "https://signin.aws.amazon.com/federation", consoleHost: "console.aws.amazon.com", defaultRegion: "us-east-1" },
  "aws-us-gov": {
    name: "AWS GovCloud (US)",
    signin: "https://signin.amazonaws-us-gov.com/federation",
    consoleHost: "console.amazonaws-us-gov.com",
    defaultRegion: "us-gov-west-1",
  },
  "aws-cn": { name: "AWS China", signin: "https://signin.amazonaws.cn/federation", consoleHost: "console.amazonaws.cn", defaultRegion: "cn-north-1" },
};

export function partitionForRegion(region: string | undefined): string {
  if (region?.startsWith("us-gov-")) return "aws-us-gov";
  if (region?.startsWith("cn-")) return "aws-cn";
  return "aws";
}

export function endpointsFor(partition: string | undefined): PartitionEndpoints {
  return PARTITIONS[partition ?? "aws"] ?? PARTITIONS.aws!;
}

export const partitionName = (partition: string) => PARTITIONS[partition]?.name ?? partition;

const REGION = /^[a-z]{2}(-gov|-iso[a-z]?)?-[a-z]+-\d{1,2}$/;
/** Multi-session console sub-domain: `<account>-<session id>.`, specific to one browser sign-in. */
const SESSION_LABEL = /^\d{12}-[a-z0-9]+$/;

export const isRegion = (s: string) => REGION.test(s);

export function consolePartition(hostname: string): string | undefined {
  const host = hostname.toLowerCase();
  return Object.keys(PARTITIONS).find((p) => {
    const h = PARTITIONS[p]!.consoleHost;
    return host === h || host.endsWith(`.${h}`);
  });
}

/** Regional services get `?region=` when a region is known. */
export function serviceUrl(service: ConsoleService, partition: string | undefined, region: string | undefined): string {
  const base = `https://${endpointsFor(partition).consoleHost}/${service.path}`;
  const query = region && !service.global ? `?region=${encodeURIComponent(region)}` : "";
  return base + query + (service.hash ?? "");
}

export function regionOf(url: string): string | undefined {
  try {
    const r = new URL(url).searchParams.get("region") ?? undefined;
    return r && isRegion(r) ? r : undefined;
  } catch {
    return undefined;
  }
}

/** Regional services only. */
export function withRegion(url: string, region: string | undefined): string {
  if (!region) return url;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  if (u.searchParams.has("region") || serviceForPath(u.pathname, u.hash)?.global) return url;
  u.searchParams.set("region", region);
  return u.toString();
}

export type NormalisedConsoleUrl =
  | { ok: true; url: string; partition: string; region?: string; service?: ConsoleService }
  | { ok: false; message: string };

const NOT_CONSOLE = "That isn't an AWS console link.";

/**
 * Drops regional and multi-session sub-domains and keeps the region as `?region=`. A federation sign-in link becomes
 * its destination, without the sign-in token.
 */
export function normaliseConsoleUrl(input: string): NormalisedConsoleUrl {
  let text = input.trim();
  if (!text) return { ok: false, message: "Paste a console link." };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text) && /^[\w.-]+\.(amazon\.com|amazonaws-us-gov\.com|amazonaws\.cn)(\/|$)/i.test(text)) {
    text = `https://${text}`;
  }
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return { ok: false, message: NOT_CONSOLE };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, message: NOT_CONSOLE };

  if (/^signin\./i.test(u.hostname) && u.pathname.endsWith("/federation")) {
    const destination = u.searchParams.get("Destination");
    return destination && !/^signin\./i.test(safeHost(destination)) ? normaliseConsoleUrl(destination) : { ok: false, message: NOT_CONSOLE };
  }

  const partition = consolePartition(u.hostname);
  if (!partition) return { ok: false, message: NOT_CONSOLE };
  const host = PARTITIONS[partition]!.consoleHost;
  const labels = u.hostname.toLowerCase().slice(0, -host.length).split(".").filter(Boolean);
  const hostRegion = labels.find((l) => !SESSION_LABEL.test(l) && isRegion(l));

  const out = new URL(`https://${host}`);
  out.pathname = u.pathname === "/" ? "/console/home" : u.pathname;
  out.search = u.search;
  out.hash = u.hash;
  const service = serviceForPath(out.pathname, out.hash);
  if (hostRegion && !out.searchParams.has("region") && !service?.global) out.searchParams.set("region", hostRegion);
  const region = out.searchParams.get("region") ?? undefined;
  return { ok: true, url: out.toString(), partition, region: region && isRegion(region) ? region : undefined, service };
}

/** Only when the text is one URL and nothing else. */
export function consoleLinkFromText(text: string | null | undefined): string | undefined {
  const t = text?.trim();
  if (!t || t.length > 4000 || /\s/.test(t)) return undefined;
  const r = normaliseConsoleUrl(t);
  return r.ok ? r.url : undefined;
}

function safeHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

export interface ConsoleUrlInfo {
  /** undefined = not a console host. */
  partition?: string;
  service?: ConsoleService;
  region?: string;
  /** e.g. the function name, bucket or log group. */
  detail?: string;
}

export function describeConsoleUrl(url: string): ConsoleUrlInfo {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return {};
  }
  const service = serviceForPath(u.pathname, u.hash);
  return { partition: consolePartition(u.hostname), service, region: regionOf(url), detail: resourceHint(u, service) };
}

/** e.g. "Lambda · my-function" or "CloudFormation". */
export function suggestBookmarkName(url: string): string {
  const { service, detail } = describeConsoleUrl(url);
  const name = service?.name ?? "Console";
  return detail ? `${name} · ${detail}` : name;
}

/** Console fragments double-encode with `$` for `%` (CloudWatch Logs). */
function decode(s: string): string {
  let out = s.replace(/\$(?=[0-9A-F]{2})/gi, "%");
  for (let i = 0; i < 3 && /%[0-9A-F]{2}/i.test(out); i++) {
    try {
      out = decodeURIComponent(out);
    } catch {
      break;
    }
  }
  return out;
}

/** "arn:aws:cloudformation:…:stack/my-stack/uuid" → "my-stack" */
function arnName(value: string): string {
  if (!value.startsWith("arn:")) return value;
  const parts = value.split(":").slice(5).join(":").split(/[/:]/).filter(Boolean);
  return parts[parts.length > 1 ? 1 : 0] ?? value;
}

function resourceHint(u: URL, service: ConsoleService | undefined): string | undefined {
  const clip = (s: string | undefined) => (s ? (s.length > 60 ? `${s.slice(0, 59)}…` : s) : undefined);
  const [route = "", hashQuery = ""] = u.hash.replace(/^#\/?/, "").split("?");
  // "#/stacks/stackinfo?stackId=arn:…"
  for (const [k, v] of new URLSearchParams(hashQuery)) if (/(id|name|arn)$/i.test(k) && v) return clip(arnName(decode(v)));
  // "#/functions/my-fn"
  const hashParts = route.split("/").filter(Boolean);
  if (hashParts.length >= 2) return clip(decode(hashParts[hashParts.length - 1]!));
  // "#InstanceDetails:instanceId=i-0abc"
  const kv = route.match(/[:;,](\w*(?:id|name|arn))=([^;&,]+)/i);
  if (kv) return clip(arnName(decode(kv[2]!)));
  // "/s3/buckets/my-bucket"; not a catalogue landing page like "/ecs/v2/clusters"
  const pathParts = u.pathname.split("/").filter(Boolean);
  if (service && u.pathname.replace(/^\//, "") === service.path) return undefined;
  if (pathParts.length >= 3 && !/^(home|homev\d|v\d)$/i.test(pathParts[pathParts.length - 1]!)) return clip(decode(pathParts[pathParts.length - 1]!));
  return undefined;
}
