// Answers a GraphQL query from a plain object, field by field. An unknown field is null, or an empty list under `nodes`
// and `edges`, which the gh CLI takes as "nothing there". Only for the fake GitHub.

type Args = Record<string, unknown>;
export type FakeGraph = { [field: string]: FakeValue };
type FakeValue = string | number | boolean | null | object | ((args: Args) => unknown);

interface Field {
  key: string;
  name: string;
  args: Args;
  /** Only for the type after `... on`. */
  on?: string;
  fields?: Field[];
}

const TOKEN = /"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|\.\.\.|[A-Za-z_]\w*|-?\d+(?:\.\d+)?|[{}()[\]:$!=@|&]|#[^\n]*/g;

function parse(query: string, vars: Args) {
  const t = (query.match(TOKEN) ?? []).filter((x) => !x.startsWith("#"));
  let i = 0;
  const fragments = new Map<string, Field[]>();
  const skipArgs = () => {
    let depth = 0;
    do {
      if (t[i] === "(") depth++;
      if (t[i] === ")") depth--;
      i++;
    } while (depth);
  };
  const value = (): unknown => {
    const x = t[i++]!;
    if (x === "$") return vars[t[i++]!];
    if (x === "[") {
      const list: unknown[] = [];
      while (t[i] !== "]") list.push(value());
      i++;
      return list;
    }
    if (x === "{") {
      const o: Args = {};
      while (t[i] !== "}") {
        const k = t[i]!;
        i += 2;
        o[k] = value();
      }
      i++;
      return o;
    }
    if (x.startsWith('"')) return JSON.parse(x) as string;
    return /^-?\d/.test(x) ? Number(x) : x === "true" ? true : x === "false" ? false : x === "null" ? null : x;
  };
  const args = (): Args => {
    const o: Args = {};
    if (t[i] !== "(") return o;
    i++;
    while (t[i] !== ")") {
      const k = t[i]!;
      i += 2;
      o[k] = value();
    }
    i++;
    return o;
  };
  const directives = () => {
    while (t[i] === "@") {
      i += 2;
      if (t[i] === "(") skipArgs();
    }
  };
  const selection = (): Field[] => {
    const out: Field[] = [];
    i++; // {
    while (t[i] !== "}") {
      if (t[i] === "...") {
        i++;
        let on: string | undefined;
        let name: string | undefined;
        if (t[i] === "on") {
          on = t[i + 1];
          i += 2;
        } else if (t[i] !== "{" && t[i] !== "@") name = t[i++];
        directives();
        out.push({ key: "", name: name ?? "", args: {}, ...(on ? { on } : {}), ...(name ? {} : { fields: selection() }) });
        continue;
      }
      let name = t[i++]!;
      const key = name;
      if (t[i] === ":") {
        i++;
        name = t[i++]!;
      }
      const a = args();
      directives();
      out.push({ key, name, args: a, ...(t[i] === "{" ? { fields: selection() } : {}) });
    }
    i++;
    return out;
  };
  let root: Field[] = [];
  while (i < t.length) {
    const word = t[i];
    if (word === "fragment") {
      const name = t[i + 1]!;
      i += 4;
      directives();
      fragments.set(name, selection());
    } else {
      while (t[i] !== "{" && i < t.length) {
        if (t[i] === "(") skipArgs();
        else i++;
      }
      root = selection();
    }
  }
  return { root, fragments };
}

export function fakeGraphql(query: string, variables: Args, graph: FakeGraph): { data: unknown; errors?: unknown[] } {
  const { root, fragments } = parse(query, variables);
  const errors: unknown[] = [];
  const pick = (from: Record<string, unknown>, fields: Field[], path: string[]): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const f of fields) {
      if (!f.key) {
        if (f.on && from.__typename && f.on !== from.__typename) continue;
        Object.assign(out, pick(from, f.fields ?? fragments.get(f.name) ?? [], path));
        continue;
      }
      let v = from[f.name];
      if (typeof v === "function") v = (v as (a: Args) => unknown)(f.args);
      if (v === undefined && f.name === "repository" && !path.length) {
        errors.push({ type: "NOT_FOUND", path: [f.key], message: `Could not resolve to a Repository with the name '${String(f.args.owner)}/${String(f.args.name)}'.` });
        v = null;
      }
      out[f.key] = shape(v, f, [...path, f.key]);
    }
    return out;
  };
  const shape = (v: unknown, f: Field, path: string[]): unknown => {
    if (Array.isArray(v)) return f.fields ? v.map((x) => pick(x as Record<string, unknown>, f.fields!, path)) : v;
    if (!f.fields) return v ?? (f.name === "totalCount" ? 0 : null);
    if (v && typeof v === "object") return pick(v as Record<string, unknown>, f.fields, path);
    if (v === null) return null;
    if (f.name === "nodes" || f.name === "edges") return [];
    if (f.name === "pageInfo") return pick({ hasNextPage: false, hasPreviousPage: false, endCursor: "", startCursor: "" }, f.fields, path);
    // A list that is empty, e.g. `comments { nodes }`. Anything else is not there.
    return f.fields.some((x) => x.name === "nodes" || x.name === "edges" || x.name === "totalCount") ? pick({}, f.fields, path) : null;
  };
  return { data: pick(graph, root, []), ...(errors.length ? { errors } : {}) };
}
