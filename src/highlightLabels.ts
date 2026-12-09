// Highlight colors with a meaning the reader chooses, e.g. red = "Tough words", blue = "Idioms".
// The meanings are kept in preferences (localStorage), one per color, and apply to every document.
import { readSetting, writeSetting } from "./preferences";

export interface HighlightColor { name: string; hex: string }
/** Meanings by lowercase hex color. A color without an entry keeps its plain color name. */
export type HighlightLabels = Record<string, string>;

export const HIGHLIGHTS: HighlightColor[] = [
  { name: "Yellow", hex: "#FFD84D" },
  { name: "Green", hex: "#5EDC9A" },
  { name: "Blue", hex: "#6CB8FF" },
  { name: "Pink", hex: "#FF8FC7" },
  { name: "Red", hex: "#FF5A4E" },
];

const KEY = "folio:highlight-labels";
const MAX_LENGTH = 30;

export function readHighlightLabels(): HighlightLabels {
  try {
    const value = JSON.parse(readSetting(KEY) || "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const labels: HighlightLabels = {};
    for (const [hex, label] of Object.entries(value)) {
      if (typeof label === "string" && label.trim()) labels[hex.toLowerCase()] = label.trim().slice(0, MAX_LENGTH);
    }
    return labels;
  } catch { return {}; }
}

/** Returns whether the meanings were saved. */
export function saveHighlightLabels(labels: HighlightLabels): boolean {
  return writeSetting(KEY, JSON.stringify(labels));
}

export const MAX_LABEL_LENGTH = MAX_LENGTH;

/** The name shown for a color: the reader's meaning if they gave one, otherwise the color name. */
export function colorName(hex: string, labels: HighlightLabels): string {
  const key = hex.toLowerCase();
  return labels[key] || HIGHLIGHTS.find(c => c.hex.toLowerCase() === key)?.name || "Highlight";
}

export function labelledHighlights(labels: HighlightLabels): HighlightColor[] {
  return HIGHLIGHTS.map(c => ({ ...c, name: colorName(c.hex, labels) }));
}
