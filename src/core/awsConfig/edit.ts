// Pure and browser-safe. Only the lines of the changed keys are touched: comments, blank lines, key order, nested
// blocks, line endings and a BOM all survive.
import type { ConfigErrorCode, FailureOf } from "../../shared/types";
import { parseIni, type IniSection } from "./ini";
import type { ConfigEdit } from "./write";

/** `null` removes the key. */
export type SectionValues = Record<string, string | null>;

export class ConfigEditError extends Error {}

const KEY = /^[a-z][a-z0-9_]*$/;

function checkValues(values: SectionValues): void {
  for (const [key, value] of Object.entries(values)) {
    if (!KEY.test(key)) throw new ConfigEditError(`"${key}" isn't a valid setting name`);
    if (value === null) continue;
    if (/[\r\n]/.test(value)) throw new ConfigEditError(`The value for ${key} can't contain line breaks`);
    if (value.trim() !== value || value === "") throw new ConfigEditError(`The value for ${key} can't be empty or padded`);
  }
}

function checkSectionName(name: string): void {
  if (!name || name.trim() !== name || /[[\]\r\n]/.test(name)) throw new ConfigEditError(`"${name}" isn't a valid section name`);
}

interface Doc {
  bom: string;
  eol: string;
  lines: string[];
  sections: IniSection[];
}

function load(text: string): Doc {
  const doc = parseIni(text);
  return {
    bom: text.startsWith("﻿") ? "﻿" : "",
    eol: /\r\n/.test(text) ? "\r\n" : "\n",
    lines: doc.lines,
    sections: doc.sections,
  };
}

function save(doc: Doc, lines: string[]): string {
  // parseIni splits on line breaks, so a file ending in a newline has a trailing "" element; keep exactly one.
  while (lines.length > 1 && lines[lines.length - 1] === "" && lines[lines.length - 2] === "") lines.pop();
  if (lines[lines.length - 1] !== "") lines.push("");
  return doc.bom + lines.join(doc.eol);
}

const line = (key: string, value: string, indent = "") => `${indent}${key} = ${value}`;
/** Rewritten and added lines keep the indent: a deeper one would continue the line above. */
const indentOf = (s: string) => /^\s*/.exec(s)![0];

function findOne(doc: Doc, name: string): IniSection | undefined {
  // The AWS CLI reads `[profile default]` as the default profile too.
  const found = doc.sections.filter((s) => s.name === name || (name === "default" && s.name === "profile default"));
  if (found.length > 1) throw new ConfigEditError(`[${name}] is in the AWS config more than once. Fix the file by hand first`);
  return found[0];
}

function appendTo(lines: string[], name: string, values: Record<string, string>): void {
  while (lines.length && lines[lines.length - 1]!.trim() === "") lines.pop();
  if (lines.length) lines.push("");
  lines.push(`[${name}]`, ...Object.entries(values).map(([k, v]) => line(k, v)), "");
}

function setValues(values: SectionValues): Record<string, string> {
  return Object.fromEntries(Object.entries(values).filter((e): e is [string, string] => e[1] !== null));
}

/** Existing keys are rewritten in place. New keys go right after the section's last setting. */
export function upsertSection(text: string, section: string, values: SectionValues): string {
  checkSectionName(section);
  checkValues(values);
  const doc = load(text);
  const lines = [...doc.lines];
  const target = findOne(doc, section);
  if (!target) {
    appendTo(lines, section, setValues(values));
    return save(doc, lines);
  }

  // Work bottom-up so earlier line numbers stay valid while we splice.
  const edits: { start: number; end: number; replacement: string[] }[] = [];
  const added: string[] = [];
  const last = target.entries.at(-1);
  const indent = last ? indentOf(lines[last.line]!) : "";
  for (const [key, value] of Object.entries(values)) {
    const existing = target.entries.filter((e) => e.key === key);
    if (existing.length === 0) {
      if (value !== null) added.push(line(key, value, indent));
      continue;
    }
    existing.forEach((e, i) => {
      // configparser keeps the last duplicate; rewrite that one and drop the others.
      const keep = value !== null && i === existing.length - 1;
      edits.push({ start: e.line, end: e.end, replacement: keep ? [line(key, value, indentOf(lines[e.line]!))] : [] });
    });
  }
  if (added.length) edits.push({ start: target.end + 1, end: target.end, replacement: added });
  edits.sort((a, b) => b.start - a.start);
  for (const e of edits) lines.splice(e.start, e.end - e.start + 1, ...e.replacement);
  return save(doc, lines);
}

export function renameKeys(text: string, section: string, renames: Record<string, string>): string {
  checkSectionName(section);
  checkValues(Object.fromEntries(Object.values(renames).map((k) => [k, null])));
  const doc = load(text);
  const target = findOne(doc, section);
  if (!target) return text;
  const lines = [...doc.lines];
  for (const e of target.entries) {
    const to = renames[e.key];
    if (to && !target.entries.some((x) => x.key === to)) lines[e.line] = lines[e.line]!.replace(/^(\s*)[^\s=:]+/, `$1${to}`);
  }
  return save(doc, lines);
}

export function appendSections(text: string, sections: { name: string; values: Record<string, string> }[]): string {
  const doc = load(text);
  const lines = [...doc.lines];
  const seen = new Set<string>();
  for (const s of sections) {
    checkSectionName(s.name);
    checkValues(s.values);
    if (seen.has(s.name) || doc.sections.some((d) => d.name === s.name)) throw new ConfigEditError(`[${s.name}] already exists`);
    seen.add(s.name);
    appendTo(lines, s.name, s.values);
  }
  return save(doc, lines);
}

/** A failure leaves `text` as it was, so nothing gets written. */
export function plan<R extends { ok: true }, F extends FailureOf<string> = FailureOf<ConfigErrorCode>>(
  text: string,
  fn: () => F | ConfigEdit<R>,
): ConfigEdit<R | F | FailureOf<"invalid">> {
  try {
    const r = fn();
    return "result" in r ? r : { text, result: r };
  } catch (err) {
    if (err instanceof ConfigEditError) return { text, result: { ok: false, code: "invalid", message: err.message } };
    throw err;
  }
}

/**
 * Remove `[section]` with its settings and the comment lines directly above its header (no blank line between),
 * which describe it, unless it's the first section (comments at the top describe the file). Other comments and
 * blank lines stay; a double blank line left behind is collapsed.
 */
export function removeSection(text: string, section: string): string {
  const doc = load(text);
  const target = findOne(doc, section);
  if (!target) return text;
  const lines = [...doc.lines];
  let start = target.line;
  const first = !doc.sections.some((s) => s.line < target.line);
  while (!first && start > 0 && /^\s*[#;]/.test(lines[start - 1]!)) start--;
  lines.splice(start, target.end - start + 1);
  if (start > 0 && lines[start - 1]?.trim() === "" && lines[start]?.trim() === "") lines.splice(start, 1);
  while (lines.length > 1 && lines[0]!.trim() === "") lines.shift();
  return save(doc, lines);
}

export function copySection(text: string, from: string, to: string): string {
  checkSectionName(to);
  const doc = load(text);
  const source = findOne(doc, from);
  if (!source) throw new ConfigEditError(`[${from}] doesn't exist`);
  if (doc.sections.some((s) => s.name === to)) throw new ConfigEditError(`[${to}] already exists`);
  const body = doc.lines.slice(source.line + 1, source.end + 1);
  const lines = [...doc.lines];
  while (lines.length && lines[lines.length - 1]!.trim() === "") lines.pop();
  if (lines.length) lines.push("");
  lines.push(`[${to}]`, ...body, "");
  return save(doc, lines);
}

export function renameSection(text: string, from: string, to: string): string {
  checkSectionName(to);
  const doc = load(text);
  const target = findOne(doc, from);
  if (!target) throw new ConfigEditError(`[${from}] doesn't exist`);
  if (from !== to && doc.sections.some((s) => s.name === to)) throw new ConfigEditError(`[${to}] already exists`);
  const lines = [...doc.lines];
  lines[target.line] = lines[target.line]!.replace(/\[[^\]]*\]/, `[${to}]`);
  return save(doc, lines);
}
