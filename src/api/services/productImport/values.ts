import { parse } from 'node-html-parser';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/** JSON.parse que devolve undefined em vez de lançar */
export function parseJson(text: string | undefined | null): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Texto simples: sem HTML, sem entidades e sem espaço repetido */
export function cleanText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  // Duas passadas: algumas lojas entregam o HTML já escapado (&lt;p&gt;)
  let text = value;
  for (let i = 0; i < 2 && /<|&[#a-z0-9]+;/i.test(text); i++) {
    text = parse(text.replace(/<(br|\/p|\/li|\/div|\/h\d)\b[^>]*>/gi, '$& ')).text;
  }
  text = text.replace(/\s+/g, ' ').trim();
  return text || undefined;
}

/**
 * Converte "R$ 1.299,90", "1,299.90", "1299.90" ou 1299.9 para centavos.
 * Zero, negativo ou texto sem número viram undefined.
 */
export function parsePriceToCents(value: unknown): number | undefined {
  let amount: number;
  if (typeof value === 'number') {
    amount = value;
  } else if (typeof value === 'string') {
    const raw = value.match(/\d[\d.,\s]*/)?.[0].replace(/\s/g, '');
    if (!raw) return undefined;
    const lastComma = raw.lastIndexOf(',');
    const lastDot = raw.lastIndexOf('.');
    let decimal = '';
    if (lastComma >= 0 && lastDot >= 0) {
      decimal = lastComma > lastDot ? ',' : '.';
    } else if (lastComma >= 0) {
      decimal = /^\d+,\d{1,2}$/.test(raw) ? ',' : '';
    } else if (lastDot >= 0) {
      // "1.299" é milhar no Brasil; "1299.90" é decimal
      decimal = /^\d{1,3}(\.\d{3})+$/.test(raw) ? '' : '.';
    }
    const [whole, fraction = ''] = decimal ? raw.split(decimal) : [raw];
    amount = Number(`${whole.replace(/[.,]/g, '')}.${fraction.replace(/[.,]/g, '') || '0'}`);
  } else {
    return undefined;
  }
  const cents = Math.round(amount * 100);
  return Number.isSafeInteger(cents) && cents > 0 ? cents : undefined;
}

/** Endereço absoluto http/https de uma foto, ou undefined */
export function absoluteUrl(value: unknown, base: URL): string | undefined {
  if (typeof value !== 'string' || !value.trim() || value.startsWith('data:')) return undefined;
  try {
    const url = new URL(value.trim(), base);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

const SIZE_LIKE =
  /^(pp|p|m|g|gg|xg|xgg|g[1-5]|eg|egg|xs|s|l|xl|xxl|xxxl|[2-5]xl|[2-5]xg|u|un|único|unico|\d{2}([.,]5)?)$/i;

export const SIZE_OPTION_NAME = /tamanho|size|talle|numera/i;

/** Público do produto, que algumas lojas publicam no campo de tamanho */
const AUDIENCE = /^(adulto|infantil|juvenil|beb[eê]|unissex|masculino|feminino|kids|adult)$/i;

/** "Tamanho: M" vira "M" */
export function normalizeSize(value: unknown): string | undefined {
  const text = typeof value === 'number' ? String(value) : cleanText(value);
  const size = text?.replace(/^(tamanho|size|talle)\s*[:-]?\s*/i, '').trim();
  return size && size.length <= 20 && !AUDIENCE.test(size) ? size : undefined;
}

export function looksLikeSize(value: string): boolean {
  return SIZE_LIKE.test(value);
}
