/** Letters, vowel signs (Hindi matras) and digits count as words; spaces, punctuation and emoji separate them. */
const NOT_WORD = /[^\p{L}\p{M}\p{N}]+/u;

/** The form in which two texts are compared: lower case, single spaces, no punctuation. Emoji-only text stays as it is. */
export function normalise(text: string): string {
  const plain = text.normalize("NFKC").toLowerCase().trim();
  return plain.split(NOT_WORD).filter(Boolean).join(" ") || plain;
}
