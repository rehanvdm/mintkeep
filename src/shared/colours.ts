// The same eight as Firefox containers, so a profile's colour is also its container's.

export const COLOUR_IDS = ["blue", "turquoise", "green", "yellow", "orange", "red", "pink", "purple"] as const;
export type ColourId = (typeof COLOUR_IDS)[number];

export interface Colour {
  id: ColourId;
  label: string;
  /** Readable in light and dark. */
  hex: string;
  /** Text on `hex`. */
  fg: string;
}

export const COLOURS: readonly Colour[] = [
  { id: "blue", label: "Blue", hex: "#2563eb", fg: "#ffffff" },
  { id: "turquoise", label: "Turquoise", hex: "#0d9488", fg: "#ffffff" },
  { id: "green", label: "Green", hex: "#16a34a", fg: "#ffffff" },
  { id: "yellow", label: "Yellow", hex: "#eab308", fg: "#422006" },
  { id: "orange", label: "Orange", hex: "#ea580c", fg: "#ffffff" },
  { id: "red", label: "Red", hex: "#dc2626", fg: "#ffffff" },
  { id: "pink", label: "Pink", hex: "#db2777", fg: "#ffffff" },
  { id: "purple", label: "Purple", hex: "#9333ea", fg: "#ffffff" },
];

export const isColour = (v: unknown): v is ColourId => typeof v === "string" && (COLOUR_IDS as readonly string[]).includes(v);

export const colourOf = (id: ColourId): Colour => COLOURS.find((c) => c.id === id)!;

export function hashColour(text: string): ColourId {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLOUR_IDS[h % COLOUR_IDS.length]!;
}

/** Picked from the id by default, so it stays the same when the group is renamed. */
export const groupColour = (g: { id: string; colour?: ColourId }): Colour => colourOf(g.colour ?? hashColour(g.id));

/** "Client A" → "CA". One word gives one letter. */
export function initials(name: string): string {
  const words = name
    .trim()
    .split(/[\s_\-./]+/)
    .filter(Boolean);
  const first = (w: string) => Array.from(w)[0] ?? "";
  if (words.length === 0) return "?";
  if (words.length === 1) return first(words[0]!).toUpperCase();
  return (first(words[0]!) + first(words[1]!)).toUpperCase();
}

/** A PNG / JPEG / WebP data URL. No SVG: it can carry script. */
export const MAX_GROUP_IMAGE = 200_000;
export const GROUP_IMAGE_SIZE = 96;

export function groupImageProblem(v: string): string | undefined {
  if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(v)) return "Use a PNG, JPEG or WebP picture.";
  if (v.length > MAX_GROUP_IMAGE) return "That picture is too big.";
  return undefined;
}
