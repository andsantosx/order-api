import { createHash, timingSafeEqual } from 'crypto';

// Digests têm sempre o mesmo tamanho: a comparação não revela nem o comprimento do segredo
const digest = (value: string) => createHash('sha256').update(value).digest();

/**
 * Compara segredos em tempo constante.
 */
export const secureCompare = (received: string, expected: string): boolean =>
  timingSafeEqual(digest(received), digest(expected));
