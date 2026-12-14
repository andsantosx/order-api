import { Page, PartialProduct, Variant } from './types';
import {
  absoluteUrl,
  asArray,
  cleanText,
  isRecord,
  normalizeSize,
  parseJson,
  parsePriceToCents,
  SIZE_OPTION_NAME,
} from './values';

/** Dados abertos da página: JSON-LD, OpenGraph e meta tags */

type Node = Record<string, unknown>;

function hasType(node: Node, type: string): boolean {
  return asArray(node['@type']).some(
    (t) => typeof t === 'string' && t.replace(/^.*\//, '') === type,
  );
}

function collectNodes(value: unknown, found: Node[], depth = 0): void {
  if (depth > 6) return;
  if (Array.isArray(value)) {
    value.forEach((item) => collectNodes(item, found, depth + 1));
  } else if (isRecord(value)) {
    found.push(value);
    for (const key of ['@graph', 'mainEntity', 'mainEntityOfPage', 'itemListElement', 'item']) {
      collectNodes(value[key], found, depth + 1);
    }
  }
}

function ldImages(value: unknown, base: URL): string[] {
  return asArray(value)
    .map((image) => absoluteUrl(isRecord(image) ? (image.contentUrl ?? image.url) : image, base))
    .filter((image): image is string => Boolean(image));
}

function ldOffer(value: unknown): { priceCents?: number; currency?: string } {
  for (const offer of asArray(value)) {
    if (!isRecord(offer)) continue;
    const spec = asArray(offer.priceSpecification).find(isRecord);
    const priceCents = parsePriceToCents(offer.price ?? offer.lowPrice ?? spec?.price);
    const currency = (offer.priceCurrency ?? spec?.priceCurrency) as string | undefined;
    if (priceCents) return { priceCents, currency };
    const nested = ldOffer(offer.offers);
    if (nested.priceCents) return { currency, ...nested };
  }
  return {};
}

function ldSizes(node: Node): string[] {
  const direct = asArray(node.size).map((size) => normalizeSize(isRecord(size) ? size.name : size));
  const properties = asArray(node.additionalProperty)
    .filter(isRecord)
    .filter((p) => SIZE_OPTION_NAME.test(String(p.name ?? p.propertyID ?? '')))
    .flatMap((p) => asArray(p.value).map(normalizeSize));
  return [...direct, ...properties].filter((size): size is string => Boolean(size));
}

export function readJsonLd(page: Page): PartialProduct {
  const nodes: Node[] = [];
  for (const script of page.root.querySelectorAll('script[type="application/ld+json"]')) {
    const text = script.rawText
      .replace(/^\s*(<!--|\/\/<!\[CDATA\[|<!\[CDATA\[)/, '')
      .replace(/(-->|\/\/\]\]>|\]\]>)\s*$/, '')
      // Quebra de linha crua dentro de um texto invalida o JSON
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f]+/g, ' ');
    collectNodes(parseJson(text), nodes);
  }
  const node =
    nodes.find((n) => hasType(n, 'ProductGroup')) ?? nodes.find((n) => hasType(n, 'Product'));
  if (!node) return {};

  const children = asArray(node.hasVariant).filter(isRecord);
  let offer = ldOffer(node.offers);
  if (!offer.priceCents) {
    const childOffers = children.map((c) => ldOffer(c.offers)).filter((o) => o.priceCents);
    childOffers.sort((a, b) => a.priceCents! - b.priceCents!);
    offer = childOffers[0] ?? offer;
  }

  const variants: Variant[] = children.map((child) => ({
    size: ldSizes(child)[0],
    color: cleanText(child.color),
    priceCents: ldOffer(child.offers).priceCents,
  }));

  const images = [
    ...ldImages(node.image, page.url),
    ...children.flatMap((c) => ldImages(c.image, page.url)),
  ];

  return {
    name: cleanText(node.name) ?? cleanText(children[0]?.name),
    description: cleanText(node.description) ?? cleanText(children[0]?.description),
    priceCents: offer.priceCents,
    currency: offer.currency,
    images,
    sizes: [...ldSizes(node), ...children.flatMap(ldSizes)],
    variants: variants.filter((v) => v.size || v.color),
  };
}

function metaValues(page: Page, ...keys: string[]): string[] {
  const values: string[] = [];
  for (const meta of page.root.querySelectorAll('meta')) {
    const key = (
      meta.getAttribute('property') ??
      meta.getAttribute('name') ??
      meta.getAttribute('itemprop') ??
      ''
    ).toLowerCase();
    const content = meta.getAttribute('content')?.trim();
    if (content && keys.includes(key)) values.push(content);
  }
  return values;
}

/** "Camiseta X | Loja Y" vira "Camiseta X" */
function withoutSiteName(title?: string, site?: string): string | undefined {
  if (!title || !site) return title;
  const parts = title.split(/\s+[|\-–—]\s+/);
  if (parts.length < 2 || parts[parts.length - 1].toLowerCase() !== site.toLowerCase()) {
    return title;
  }
  return parts.slice(0, -1).join(' - ');
}

export function readOpenGraph(page: Page): PartialProduct {
  const first = (...keys: string[]) => metaValues(page, ...keys)[0];
  return {
    name: withoutSiteName(cleanText(first('og:title')), first('og:site_name')),
    description: cleanText(first('og:description')),
    priceCents: parsePriceToCents(first('product:price:amount', 'og:price:amount')),
    currency: first('product:price:currency', 'og:price:currency'),
    images: metaValues(page, 'og:image', 'og:image:url', 'og:image:secure_url')
      .map((image) => absoluteUrl(image, page.url))
      .filter((image): image is string => Boolean(image)),
  };
}

export function pageTitle(page: Page): string | undefined {
  return cleanText(
    page.root.querySelector('h1')?.text || page.root.querySelector('title')?.text?.split(' | ')[0],
  );
}

export function readMeta(page: Page): PartialProduct {
  const itemprop = (name: string) => {
    const element = page.root.querySelector(`[itemprop="${name}"]`);
    return element?.getAttribute('content') ?? element?.getAttribute('src') ?? element?.text;
  };
  const priceCents = parsePriceToCents(itemprop('price'));
  const image = absoluteUrl(itemprop('image'), page.url);
  return {
    // Título sozinho não é produto: qualquer página tem um
    name: priceCents || image ? pageTitle(page) : undefined,
    description: cleanText(metaValues(page, 'description')[0]),
    priceCents,
    currency: itemprop('priceCurrency') || undefined,
    images: image ? [image] : [],
  };
}
