/**
 * Générateur de clés d'ordre fractionnaires en base 62 (strictement ordonnées en ASCII).
 * Permet des insertions arbitraires entre deux éléments sans jamais réindexer toute la liste.
 */
const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE = ALPHABET.length; // 62

function charIndex(ch: string): number {
  const idx = ALPHABET.indexOf(ch);
  if (idx === -1) {
    throw new Error(`Caractère invalide dans une orderKey: '${ch}'`);
  }
  return idx;
}

/** Transforme un identifiant de pair en suffixe déterministe de 3 caractères (hors '0'). */
function tieBreakerSuffix(tieBreaker: string): string {
  let hash = 2166136261;
  for (let i = 0; i < tieBreaker.length; i++) {
    hash ^= tieBreaker.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  let n = hash >>> 0;
  let out = "";
  for (let i = 0; i < 3; i++) {
    // 1..61 (jamais '0' en fin de clé pour préserver la densité entre clés)
    const idx = 1 + (n % (BASE - 1));
    out += ALPHABET[idx];
    n = Math.floor(n / (BASE - 1));
  }
  return out;
}

/**
 * Calcule une clé strictement comprise entre `before` et `after` (ou au début / à la fin).
 * Si `before === after` (cas limite), étend la clé de manière déterministe.
 */
export function generateOrderKey(
  before: string | null,
  after: string | null,
  tieBreaker: string
): string {
  const a = before ?? "";
  let b = after ?? "";

  if (a !== "" && b !== "" && a >= b) {
    // Garde-fou si deux clés égales étaient passées : on libère la borne supérieure.
    b = "";
  }

  let prefix = "";
  let i = 0;

  while (true) {
    const ia = i < a.length ? charIndex(a[i]!) : 0;
    const ib = b === "" ? BASE : i < b.length ? charIndex(b[i]!) : 0;

    if (ib - ia > 1) {
      const mid = Math.floor((ia + ib) / 2);
      const baseKey = prefix + ALPHABET[mid]!;
      return baseKey + tieBreakerSuffix(tieBreaker);
    }

    if (ib - ia === 1) {
      prefix += ALPHABET[ia]!;
      b = "";
      i++;
      continue;
    }

    // ia === ib : on avance dans le préfixe commun
    prefix += ALPHABET[ia]!;
    i++;
  }
}
