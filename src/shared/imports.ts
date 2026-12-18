import type { ImportSource, ProfileSummary } from "./types";

export const IMPORT_SOURCES: ImportSource[] = ["aws-vault", "granted", "leapp"];

const LABELS: Record<ImportSource, string> = { "aws-vault": "aws-vault", granted: "Granted", leapp: "Leapp" };

export const importLabel = (s: ImportSource) => LABELS[s];

export const isImportSource = (s: unknown): s is ImportSource => IMPORT_SOURCES.includes(s as ImportSource);

/** A name in both (Leapp writes a running session into the files) is one row: the file's, offering the import. */
export function withImportRows(profiles: ProfileSummary[], waiting: ProfileSummary[]): ProfileSummary[] {
  const rows = new Map(waiting.map((p) => [p.name, p]));
  const inFiles = profiles.map((p) => (rows.delete(p.name) ? { ...p, importFrom: "leapp" as const } : p));
  return [...inFiles, ...rows.values()];
}
