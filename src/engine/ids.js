// @ts-check
/**
 * Node id generation. Each editing session gets a random prefix and counts
 * up from there, so ids are short, readable and very unlikely to collide
 * with ids already in a document.
 */

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

function randomPrefix(length = 6) {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out;
}

/**
 * @param {{ prefix?: string, taken?: (id: string) => boolean }} [options]
 *   `taken` lets the generator skip ids that already exist.
 * @returns {() => string}
 */
export function createIdGenerator({ prefix = randomPrefix(), taken = () => false } = {}) {
  let counter = 0;
  return () => {
    let id;
    do {
      id = `${prefix}-${(counter++).toString(36)}`;
    } while (taken(id));
    return id;
  };
}
