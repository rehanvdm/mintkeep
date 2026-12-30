// Pure and browser-safe: the app, the UI and the `mintkeep` command all use it, so an agent gets the same answer
// everywhere.

/** STS GetScopedCredentials' limit on the minified JSON. */
export const MAX_POLICY_CHARS = 2048;
/** Before minifying: an agent may send it pretty-printed. */
export const MAX_POLICY_INPUT = 8192;
export const POLICY_VERSION = "2012-10-17";
/**
 * Anything outside the characters STS takes in a policy (printable Latin-1), plus the invisible ones in it: a bidi or
 * zero-width character could make the prompt show something else than what's asked.
 */
const BAD_CHARS = /[^\x20-\x7e\xa1-\xac\xae-\xff]/;

export const SCOPED_IAM_STATEMENT = '{"Effect": "Allow", "Action": "sts:GetScopedCredentials", "Resource": "*"}';
export const SCOPED_DENIED_MESSAGE = `AWS denied sts:GetScopedCredentials: the role or user needs it allowed (add ${SCOPED_IAM_STATEMENT} to its permissions), or turn off "Scoped credentials only" in Settings → Agents → Permissions.`;

export type PolicyEffect = "Allow" | "Deny";

export interface PolicyStatement {
  sid?: string;
  effect: PolicyEffect;
  /** `Action`, or for a Deny `NotAction` (then `notAction` is true). */
  actions: string[];
  notAction?: boolean;
  resources: string[];
  notResource?: boolean;
  condition?: Record<string, Record<string, unknown>>;
}

export interface AgentPolicy {
  /** Minified JSON, with `Version` filled in. */
  text: string;
  statements: PolicyStatement[];
  /** In Allow statements (`*`, `s3:*`, `s3:Get*`): the user always has to answer. */
  wildcardActions: string[];
  /** In Allow statements: allowed, marked in the prompt. */
  wildcardResources: string[];
}

export type PolicyCheck = { ok: true; policy: AgentPolicy } | { ok: false; message: string };

const STATEMENT_KEYS = new Set(["Sid", "Effect", "Action", "NotAction", "Resource", "NotResource", "Condition", "Principal", "NotPrincipal"]);
const TOP_KEYS = new Set(["Version", "Id", "Statement"]);
/** `service:Action` with IAM wildcards, or `*` alone. */
const ACTION = /^(?:\*|[a-z0-9][a-z0-9-]*:[A-Za-z0-9*?]+)$/;
export const hasWildcard = (s: string) => /[*?]/.test(s);

/**
 * Any other verb counts as one that can change something, so a new AWS verb is marked too. Not here, as some of their
 * actions do: Test (elasticache:TestFailover), Verify (ses:VerifyEmailIdentity), Check (license-manager:CheckInLicense).
 * shortcut: goes by the verb, so the few Get actions AWS lists as writes (sts:GetFederationToken) aren't marked; use
 * AWS's service reference (servicereference.us-east-1.amazonaws.com) if that matters.
 */
const READ_VERB =
  /^(?:Batch|Admin|PartiQL)?(?:Get|GET|HEAD|OPTIONS|Head|List|Describe|Read|View|Query|Scan|Search|Select|Filter|Lookup|Validate|Simulate|Preview|Estimate|Decrypt)(?![a-z])/;

/** The part of an action that can change something: "s3:DeleteObject" → "Delete". "" when it only reads. */
export function mutatingVerb(action: string): string {
  const name = action.slice(action.indexOf(":") + 1);
  return READ_VERB.test(name) ? "" : /^(?:Batch|Admin|PartiQL)?[A-Z]*[a-z]*/.exec(name)![0];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** undefined = neither a string nor a non-empty list of strings. */
function stringList(v: unknown): string[] | undefined {
  if (typeof v === "string") return v ? [v] : undefined;
  if (!Array.isArray(v) || v.length === 0 || !v.every((x) => typeof x === "string" && x)) return undefined;
  return v as string[];
}

/** Messages tell the agent what to change. */
export function checkPolicy(input: unknown): PolicyCheck {
  const bad = (message: string): PolicyCheck => ({ ok: false, message });
  let doc: unknown = input;
  if (typeof input === "string") {
    if (input.length > MAX_POLICY_INPUT) return bad(`The policy is ${input.length} characters. Send at most ${MAX_POLICY_INPUT}. Once minified, it can have at most ${MAX_POLICY_CHARS}.`);
    try {
      doc = JSON.parse(input);
    } catch {
      // Not the parser's message: it can quote the text, and `--policy @FILE` may point at a file that isn't a policy.
      return bad("The policy isn't valid JSON.");
    }
  }
  if (!isObject(doc)) return bad('The policy must be a JSON object: {"Version": "2012-10-17", "Statement": [...]}.');
  const extra = Object.keys(doc).filter((k) => !TOP_KEYS.has(k));
  if (extra.length) return bad(`The policy has ${extra.map((k) => `"${k}"`).join(", ")}; only Version, Id and Statement belong at the top.`);
  if (doc.Version !== undefined && doc.Version !== POLICY_VERSION) return bad(`"Version" must be "${POLICY_VERSION}" (or left out).`);
  const raw = Array.isArray(doc.Statement) ? doc.Statement : doc.Statement === undefined ? [] : [doc.Statement];
  if (raw.length === 0) return bad('The policy has no "Statement".');

  const statements: PolicyStatement[] = [];
  for (const [i, s] of raw.entries()) {
    const label = isObject(s) && typeof s.Sid === "string" && s.Sid ? `Statement ${i + 1} ("${s.Sid}")` : `Statement ${i + 1}`;
    const r = checkStatement(s, label);
    if (typeof r === "string") return bad(r);
    statements.push(r);
  }

  const text = JSON.stringify({ ...doc, Version: POLICY_VERSION });
  if (BAD_CHARS.test(text)) return bad("The policy has characters AWS doesn't take (non-Latin, invisible or control characters). Use plain text.");
  if (text.length > MAX_POLICY_CHARS) {
    return bad(`The policy is ${text.length} characters once minified. The limit is ${MAX_POLICY_CHARS}. Ask only for the actions and resources this task needs.`);
  }
  const allows = statements.filter((s) => s.effect === "Allow");
  if (!allows.length) return bad('The policy allows nothing: add an "Allow" statement with the actions this task needs.');
  return {
    ok: true,
    policy: {
      text,
      statements,
      wildcardActions: unique(allows.flatMap((s) => s.actions.filter(hasWildcard))),
      wildcardResources: unique(allows.flatMap((s) => s.resources.filter(hasWildcard))),
    },
  };
}

function checkStatement(s: unknown, label: string): PolicyStatement | string {
  if (!isObject(s)) return `${label} must be an object.`;
  const extra = Object.keys(s).filter((k) => !STATEMENT_KEYS.has(k));
  if (extra.length) return `${label} has ${extra.map((k) => `"${k}"`).join(", ")}, which isn't a statement key.`;
  if (s.Principal !== undefined || s.NotPrincipal !== undefined) return `${label} names a Principal. A scope-down policy can't have one, so remove it.`;
  if (s.Sid !== undefined && typeof s.Sid !== "string") return `${label}: "Sid" must be text.`;
  if (s.Effect !== "Allow" && s.Effect !== "Deny") return `${label}: "Effect" must be "Allow" or "Deny".`;
  const effect = s.Effect;
  if (s.Action !== undefined && s.NotAction !== undefined) return `${label} has both "Action" and "NotAction". Use only one.`;
  if (s.Resource !== undefined && s.NotResource !== undefined) return `${label} has both "Resource" and "NotResource". Use only one.`;
  if (effect === "Allow" && s.NotAction !== undefined) return `${label} allows with "NotAction", which allows everything else. Use "Action" and name each action.`;
  if (effect === "Allow" && s.NotResource !== undefined) return `${label} allows with "NotResource", which allows everything else. Use "Resource" and name each resource.`;

  const notAction = s.NotAction !== undefined;
  const actions = stringList(notAction ? s.NotAction : s.Action);
  if (!actions) return `${label} needs "Action": an action like "s3:GetObject", or a list of them.`;
  const badAction = actions.find((a) => !ACTION.test(a));
  if (badAction) return `${label}: "${badAction}" isn't an action. Write service:Action, e.g. "s3:GetObject".`;

  const notResource = s.NotResource !== undefined;
  const resources = stringList(notResource ? s.NotResource : s.Resource);
  if (!resources) return `${label} needs "Resource": an ARN like "arn:aws:s3:::my-bucket/logs/*", or "*" for actions that take no resource.`;
  const badResource = resources.find((r) => r !== "*" && !r.startsWith("arn:"));
  if (badResource) return `${label}: "${badResource}" isn't a resource. Write an ARN (arn:…), or "*" for actions that take no resource.`;

  let condition: PolicyStatement["condition"];
  if (s.Condition !== undefined) {
    if (!isObject(s.Condition) || !Object.values(s.Condition).every(isObject)) {
      return `${label}: "Condition" must look like {"StringEquals": {"aws:RequestedRegion": "eu-west-1"}}.`;
    }
    condition = s.Condition as PolicyStatement["condition"];
  }
  return {
    ...(typeof s.Sid === "string" && s.Sid ? { sid: s.Sid } : {}),
    effect,
    actions,
    ...(notAction ? { notAction } : {}),
    resources,
    ...(notResource ? { notResource } : {}),
    ...(condition ? { condition } : {}),
  };
}

const unique = (xs: string[]) => [...new Set(xs)];

/**
 * `wanted` may hold wildcards too. A `*` in the pattern matches them. A `?` matches one character but not a wanted `*`,
 * which could be many.
 */
export function patternCovers(pattern: string, wanted: string, ignoreCase = false): boolean {
  const p = ignoreCase ? pattern.toLowerCase() : pattern;
  const w = ignoreCase ? wanted.toLowerCase() : wanted;
  // memo[i][j]: does p from i cover w from j
  const memo = new Map<number, boolean>();
  const at = (i: number, j: number): boolean => {
    const k = i * (w.length + 1) + j;
    const hit = memo.get(k);
    if (hit !== undefined) return hit;
    let r: boolean;
    if (i === p.length) r = j === w.length;
    else if (p[i] === "*") r = at(i + 1, j) || (j < w.length && at(i, j + 1));
    else if (j === w.length) r = false;
    else if (p[i] === "?") r = w[j] !== "*" && at(i + 1, j + 1);
    else r = p[i] === w[j] && w[j] !== "*" && w[j] !== "?" ? at(i + 1, j + 1) : false;
    memo.set(k, r);
    return r;
  };
  return at(0, 0);
}

/** Order-independent. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (isObject(v)) {
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

/**
 * Every action + resource pair must fall in one granted Allow statement whose condition is the same or absent. New Deny
 * statements only take away, so they don't stop a match. A granted policy with Deny statements only covers an identical
 * one: working out what its Denies cut isn't worth the risk.
 */
export function policyCovers(granted: AgentPolicy, wanted: AgentPolicy): boolean {
  if (granted.statements.some((s) => s.effect === "Deny")) return canonical(JSON.parse(granted.text)) === canonical(JSON.parse(wanted.text));
  return policyGaps(granted.statements, wanted).length === 0;
}

export interface PolicyGap {
  action: string;
  /** Where it was asked and isn't allowed. */
  resources: string[];
  /** Empty = nowhere. */
  allowedOn: string[];
}

/** Denies in `granted` aren't looked at. */
export function policyGaps(granted: PolicyStatement[], wanted: AgentPolicy): PolicyGap[] {
  const allows = granted.filter((s) => s.effect === "Allow");
  return wanted.statements
    .filter((s) => s.effect === "Allow")
    .flatMap((w) =>
      w.actions.flatMap((action): PolicyGap[] => {
        const same = allows.filter((g) => g.actions.some((ga) => patternCovers(ga, action, true)));
        const usable = same.filter((g) => !g.condition || (w.condition && canonical(g.condition) === canonical(w.condition)));
        const resources = w.resources.filter((r) => !usable.some((g) => g.resources.some((gr) => patternCovers(gr, r))));
        if (!resources.length) return [];
        const allowedOn = unique(same.flatMap((g) => g.resources.map((r) => (g.condition ? `${r} with the condition ${JSON.stringify(g.condition)}` : r))));
        return [{ action, resources, allowedOn }];
      }),
    );
}

/**
 * undefined when either has a Deny (a Deny of one would cut into the other) or the result is over the limit. The new
 * policy then replaces the old one.
 */
export function mergePolicies(granted: AgentPolicy, wanted: AgentPolicy): AgentPolicy | undefined {
  if ([...granted.statements, ...wanted.statements].some((s) => s.effect === "Deny")) return undefined;
  const statements = [...rawStatements(granted), ...rawStatements(wanted)];
  const seen = new Set<string>();
  const kept = statements.filter((s) => {
    const k = canonical({ ...s, Sid: undefined });
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  // Two statements may share a Sid; IAM wants them unique, so the merge drops Sids that repeat.
  const sids = new Set<string>();
  const unrepeated = kept.map((s) => {
    if (typeof s.Sid !== "string") return s;
    if (!sids.has(s.Sid)) return sids.add(s.Sid), s;
    const { Sid: _, ...rest } = s;
    return rest;
  });
  const r = checkPolicy({ Version: POLICY_VERSION, Statement: unrepeated });
  return r.ok ? r.policy : undefined;
}

function rawStatements(p: AgentPolicy): Record<string, unknown>[] {
  const doc = JSON.parse(p.text) as { Statement: unknown };
  return (Array.isArray(doc.Statement) ? doc.Statement : [doc.Statement]) as Record<string, unknown>[];
}
