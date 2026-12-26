import { wordFor } from "../../../shared/words.ts";

const MAX = { words: 200, depth: 8, text: 2000 };

/** What another program sent, as {{words}}: {"employee": {"name": "Ravi"}} gives employee_name. */
export function wordsFrom(body: object): Record<string, string> {
  const words: Record<string, string> = {};
  const add = (path: string[], value: unknown) => {
    if (path.length > MAX.depth || Object.keys(words).length >= MAX.words) return;
    if (value !== null && typeof value === "object") {
      for (const [key, part] of Object.entries(value)) add([...path, Array.isArray(value) ? String(Number(key) + 1) : key], part);
      return;
    }
    const name = wordFor(path.join("_")) || `field${Object.keys(words).length + 1}`;
    if (!Object.hasOwn(words, name)) words[name] = String(value ?? "").slice(0, MAX.text);
  };
  add([], body);
  return words;
}

/** The answer of another program as words. One that is not JSON with fields becomes the single word "answer". */
export function answerWords(text: string): Record<string, string> {
  let value: unknown = text;
  try { value = JSON.parse(text); } catch { /* plain text */ }
  return wordsFrom(value !== null && typeof value === "object" ? value : { answer: value });
}
