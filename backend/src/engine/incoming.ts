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

/** "Employee name" as "Employee_name". Empty when it has no English letter or digit. */
function wordFor(key: string): string {
  const word = key.normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return (/^\d/.test(word) ? `f${word}` : word).slice(0, 40);
}
