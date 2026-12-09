// English -> Hindi dictionary: an offline word list the reader imports once (kept in IndexedDB),
// with an optional online lookup for words the list doesn't have.
import { del, get, set } from "idb-keyval";
import { readSetting, writeSetting } from "./preferences";

const STORE_KEY = "folio:dictionary";
const MODE_KEY = "folio:dictionary-mode";
const ENDPOINT = "https://api.mymemory.translated.net/get";

type Entries = Record<string, string>;

export type DictionaryMode = "offline-online" | "offline";
export const readDictionaryMode = (): DictionaryMode => readSetting(MODE_KEY) === "offline" ? "offline" : "offline-online";
export const saveDictionaryMode = (mode: DictionaryMode) => writeSetting(MODE_KEY, mode);

const normalize = (word: string) => word.toLowerCase().replace(/[\u2019]/g, "'").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").replace(/\s+/g, " ");

function meaningText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return value.map(meaningText).filter(Boolean).join("; ");
  return "";
}

/**
 * Reads a word list: JSON ({"word": "meaning"} or [{"word", "meaning"}] or [["word", "meaning"]]),
 * or plain text with one "word<TAB>meaning" (or "word,meaning" / "word|meaning") per line.
 */
export function parseDictionary(text: string): Entries {
  const entries: Entries = {};
  const add = (word: unknown, meaning: unknown) => {
    const key = typeof word === "string" ? normalize(word) : "";
    const value = meaningText(meaning);
    if (!key || !value) return;
    entries[key] = entries[key] && !entries[key].includes(value) ? `${entries[key]}; ${value}` : value;
  };
  const body = text.replace(/^\uFEFF/, "").trim();
  if (body.startsWith("{") || body.startsWith("[")) {
    const data = JSON.parse(body);
    if (Array.isArray(data)) {
      for (const row of data) {
        if (Array.isArray(row)) add(row[0], row.slice(1));
        else if (row && typeof row === "object") {
          const r = row as Record<string, unknown>;
          add(r.word ?? r.english ?? r.en ?? r.headword ?? r.term, r.meaning ?? r.hindi ?? r.hi ?? r.translation ?? r.definition);
        }
      }
    } else if (data && typeof data === "object") {
      for (const [word, meaning] of Object.entries(data)) add(word, meaning);
    }
    return entries;
  }
  for (const line of body.split(/\r?\n/)) {
    const separator = ["\t", "|", ","].find(s => line.includes(s));
    if (!separator) continue;
    const at = line.indexOf(separator);
    add(line.slice(0, at).replace(/^"|"$/g, ""), line.slice(at + 1).replace(/^"|"$/g, ""));
  }
  return entries;
}

let loaded: Promise<Entries | null> | null = null;
const entries = () => (loaded ??= get<Entries>(STORE_KEY).then(value => value ?? null).catch(() => null));

/** Number of words in the imported list, or 0 when there isn't one. */
export async function dictionarySize(): Promise<number> {
  const all = await entries();
  return all ? Object.keys(all).length : 0;
}

export async function importDictionary(file: File): Promise<number> {
  const parsed = parseDictionary(await file.text());
  const count = Object.keys(parsed).length;
  if (!count) throw new Error("No word-meaning pairs found in that file.");
  await set(STORE_KEY, parsed);
  loaded = Promise.resolve(parsed);
  return count;
}

export async function clearDictionary() {
  await del(STORE_KEY);
  loaded = Promise.resolve(null);
}

/** The word itself, then simple endings removed (plurals, -ed, -ing, -ly), so "walked" finds "walk". */
function candidates(word: string): string[] {
  const out = [word];
  const rules: [RegExp, string][] = [
    [/ies$/, "y"], [/(s|x|z|ch|sh)es$/, "$1"], [/s$/, ""], [/ied$/, "y"], [/ed$/, ""], [/d$/, ""],
    [/ing$/, ""], [/ing$/, "e"], [/ly$/, ""], [/er$/, ""], [/est$/, ""],
  ];
  for (const [pattern, replacement] of rules) {
    if (pattern.test(word)) {
      const next = word.replace(pattern, replacement);
      if (next.length > 2 && !out.includes(next)) out.push(next);
    }
  }
  return out;
}

export interface DictionaryResult {
  word: string;
  meaning: string | null;
  source: "offline" | "online" | null;
  /** Set when the online service couldn't be reached. */
  offlineNote?: string;
}

async function lookupOnline(word: string): Promise<string | null> {
  if (window.folioDesktop) return window.folioDesktop.lookupWord(word);
  const response = await fetch(`${ENDPOINT}?q=${encodeURIComponent(word)}&langpair=en%7Chi`, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error("service error");
  const data = await response.json();
  const meanings: string[] = [];
  const add = (value: unknown) => {
    const text = typeof value === "string" ? value.trim() : "";
    if (text && text.toLowerCase() !== word.toLowerCase() && !meanings.includes(text)) meanings.push(text);
  };
  add(data?.responseData?.translatedText);
  for (const match of Array.isArray(data?.matches) ? data.matches : []) add(match?.translation);
  return meanings.length ? meanings.slice(0, 4).join("; ") : null;
}

export async function lookupWord(text: string, mode: DictionaryMode): Promise<DictionaryResult> {
  const word = normalize(text);
  const all = await entries();
  if (all && word) {
    for (const form of candidates(word)) {
      if (all[form]) return { word, meaning: all[form], source: "offline" };
    }
  }
  if (mode === "offline" || !word) return { word, meaning: null, source: null };
  try {
    const meaning = await lookupOnline(word);
    return { word, meaning, source: meaning ? "online" : null };
  } catch {
    return { word, meaning: null, source: null, offlineNote: "Couldn't reach the online dictionary. Check your internet connection." };
  }
}
