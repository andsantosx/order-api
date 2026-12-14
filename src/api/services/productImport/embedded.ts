import { Page, PartialProduct } from './types';
import {
  absoluteUrl,
  asArray,
  cleanText,
  isRecord,
  looksLikeSize,
  normalizeSize,
  parseJson,
  parsePriceToCents,
  SIZE_OPTION_NAME,
} from './values';

/** Estado que lojas em React/Vue deixam no HTML (Next, Nuxt, Redux e afins) */

/** Lê o JSON que começa em `start`, contando chaves e respeitando textos */
export function sliceJson(text: string, start: number): unknown {
  const open = text[start];
  if (open !== '{' && open !== '[') return undefined;
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      if (char === '\\') i++;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
    } else if (char === '{' || char === '[') {
      depth++;
    } else if (char === '}' || char === ']') {
      depth--;
      if (depth === 0) return parseJson(text.slice(start, i + 1));
    }
  }
  return undefined;
}

/** `window.X = {...}`, `var X = [...]` ou `LS.product = {...}` */
export function readAssignment(html: string, name: string): unknown {
  const escaped = name.replace(/[.$]/g, '\\$&');
  const match = new RegExp(`(?<![\\w$])${escaped}\\s*=\\s*(?=[{[])`).exec(html);
  return match ? sliceJson(html, match.index + match[0].length) : undefined;
}

const STATE_NAMES = ['__INITIAL_STATE__', '__PRELOADED_STATE__', '__NUXT__', '__STATE__'];

function stateTrees(page: Page): unknown[] {
  const scripts = page.root
    .querySelectorAll('script#__NEXT_DATA__, script[type="application/json"]')
    .map((script) => parseJson(script.rawText));
  return [...scripts, ...STATE_NAMES.map((name) => readAssignment(page.html, name))].filter(
    (tree) => tree !== undefined,
  );
}

const NAME_KEYS = ['name', 'title', 'productName', 'displayName'];
const PRICE_KEYS = [
  'salePrice',
  'sellingPrice',
  'finalPrice',
  'currentPrice',
  'priceValue',
  'bestPrice',
  'price',
  'Price',
  'listPrice',
];
const CENT_KEYS = ['priceInCents', 'priceCents', 'price_cents', 'price_in_cents'];
const IMAGE_KEYS = ['images', 'photos', 'pictures', 'gallery', 'medias', 'media', 'image'];
const VARIANT_KEYS = ['variants', 'variations', 'skus', 'sizes', 'items', 'options'];
const DESCRIPTION_KEYS = ['description', 'descriptionHtml', 'longDescription', 'body_html'];

type Node = Record<string, unknown>;

function firstText(node: Node, keys: string[]): string | undefined {
  for (const key of keys) {
    const text = cleanText(node[key]);
    if (text) return text;
  }
  return undefined;
}

function priceOf(node: Node): number | undefined {
  for (const key of CENT_KEYS) {
    const cents = Number(node[key]);
    if (Number.isInteger(cents) && cents > 0) return cents;
  }
  for (const key of PRICE_KEYS) {
    const value = node[key];
    const price = parsePriceToCents(
      isRecord(value) ? (value.value ?? value.amount ?? value.price) : value,
    );
    if (price) return price;
  }
  return undefined;
}

function imagesOf(node: Node, base: URL): string[] {
  for (const key of IMAGE_KEYS) {
    const images = asArray(node[key])
      .map((image) =>
        isRecord(image)
          ? (image.url ?? image.src ?? image.imageUrl ?? image.large ?? image.original)
          : image,
      )
      // Um texto solto como "camiseta" viraria um caminho relativo
      .filter((image) => typeof image === 'string' && /^(https?:)?\/\/|^\//.test(image))
      .map((image) => absoluteUrl(image, base))
      .filter((image): image is string => Boolean(image));
    if (images.length) return images;
  }
  return [];
}

function sizesOf(node: Node): string[] {
  const sizes: (string | undefined)[] = [];
  for (const key of VARIANT_KEYS) {
    for (const variant of asArray(node[key])) {
      if (isRecord(variant)) {
        // Opção do tipo { name: "Tamanho", values: [...] }
        if (SIZE_OPTION_NAME.test(String(variant.name ?? variant.label ?? ''))) {
          asArray(variant.values ?? variant.options).forEach((value) =>
            sizes.push(normalizeSize(isRecord(value) ? (value.name ?? value.value) : value)),
          );
        }
        sizes.push(normalizeSize(variant.size ?? variant.Tamanho ?? variant.tamanho));
      } else if (key === 'sizes') {
        sizes.push(normalizeSize(variant));
      }
    }
  }
  return sizes.filter((size): size is string => Boolean(size) && looksLikeSize(size as string));
}

/**
 * Seletor de cor e tamanho separado do nó do produto (Renner):
 * `{ groupTwoId: 'size', groupOne: [{ refs: [{ type: 'size', name: 'M' }] }] }`
 */
function sizeGroupOf(node: Node): string[] {
  if (node.groupOneId !== 'size' && node.groupTwoId !== 'size') return [];
  const sizes = asArray(node.groupOne)
    .filter(isRecord)
    .flatMap((option) => [option, ...asArray(option.refs).filter(isRecord)])
    .filter((option) => option.type === 'size')
    .map((option) => normalizeSize(option.name))
    .filter((size): size is string => Boolean(size));
  return [...new Set(sizes)];
}

/** Sem acento, pontuação nem caixa, para comparar nomes */
const simplify = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/**
 * Procura o objeto que descreve o produto da página.
 * `hint` é o título já conhecido: evita pegar um "produto relacionado".
 */
export function readEmbeddedState(page: Page, hint?: string): PartialProduct {
  const wanted = hint ? simplify(hint) : '';
  let best: { score: number; product: PartialProduct } | undefined;
  let visited = 0;
  let groupSizes: string[] = [];

  const visit = (value: unknown, depth: number) => {
    if (depth > 12 || visited > 50_000) return;
    visited++;
    if (Array.isArray(value)) {
      value.forEach((item) => visit(item, depth + 1));
      return;
    }
    if (!isRecord(value)) return;
    Object.values(value).forEach((child) => visit(child, depth + 1));
    if (!groupSizes.length) groupSizes = sizeGroupOf(value);

    const name = firstText(value, NAME_KEYS);
    if (!name || name.length < 3) return;
    const priceCents = priceOf(value);
    const images = imagesOf(value, page.url);
    const sizes = sizesOf(value);
    if (!(priceCents && (images.length || sizes.length)) && !(images.length && sizes.length))
      return;

    const simple = simplify(name);
    const matches = !wanted || wanted.includes(simple) || simple.includes(wanted);
    if (!matches) return;
    const description = firstText(value, DESCRIPTION_KEYS);
    const score =
      (priceCents ? 3 : 0) +
      Math.min(images.length, 3) +
      (sizes.length ? 2 : 0) +
      (description ? 1 : 0);
    if (!best || score > best.score) {
      best = { score, product: { name, priceCents, images, sizes, description } };
    }
  };

  stateTrees(page).forEach((tree) => visit(tree, 0));
  const product = best?.product ?? {};
  return product.sizes?.length || !groupSizes.length ? product : { ...product, sizes: groupSizes };
}
