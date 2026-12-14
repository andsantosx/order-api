import { Page, PartialProduct, PlatformReader, Variant } from '../types';
import {
  absoluteUrl,
  asArray,
  cleanText,
  isRecord,
  normalizeSize,
  parseJson,
  parsePriceToCents,
  SIZE_OPTION_NAME,
} from '../values';

const COLOR_OPTION_NAME = /^\s*(cor(es)?|colou?r)\s*$/i;

function htmlVariants(page: Page): PartialProduct {
  const raw = page.root
    .querySelector('[data-product_variations]')
    ?.getAttribute('data-product_variations');
  const list = asArray(parseJson(raw)).filter(isRecord);
  const images: string[] = page.root
    .querySelectorAll('.woocommerce-product-gallery__image a[href]')
    .map((link) => absoluteUrl(link.getAttribute('href'), page.url))
    .filter((image): image is string => Boolean(image));

  const variants: Variant[] = list.map((v) => {
    const attributes = isRecord(v.attributes) ? Object.entries(v.attributes) : [];
    const attribute = (pattern: RegExp) => attributes.find(([key]) => pattern.test(key))?.[1];
    if (isRecord(v.image)) {
      const image = absoluteUrl(v.image.full_src ?? v.image.url, page.url);
      if (image) images.push(image);
    }
    const size = normalizeSize(attribute(SIZE_OPTION_NAME));
    return {
      // O valor é o slug do termo ("m", "gg")
      size: size && size.length <= 4 ? size.toUpperCase() : size,
      color: cleanText(attribute(/_(pa_)?(cor|color)/i)),
      priceCents: parsePriceToCents(v.display_price),
    };
  });
  const prices = variants.map((v) => v.priceCents).filter((p): p is number => Boolean(p));

  return {
    priceCents: prices.length ? Math.min(...prices) : undefined,
    images,
    sizes: variants.map((v) => v.size).filter((size): size is string => Boolean(size)),
    variants: variants.filter((v) => v.size || v.color),
  };
}

/** Tamanhos e cores dos atributos; as variações da Store API citam os termos pelo slug */
function apiOptions(product: Record<string, unknown>): PartialProduct {
  const attributes = asArray(product.attributes).filter(isRecord);
  const terms = (pattern: RegExp) =>
    attributes
      .filter((a) => pattern.test(String(a.name)))
      .flatMap((a) => asArray(a.terms).filter(isRecord));
  const sizeTerms = terms(SIZE_OPTION_NAME);
  const colorTerms = terms(COLOR_OPTION_NAME);
  const sizes = sizeTerms
    .map((term) => normalizeSize(term.name))
    .filter((size): size is string => Boolean(size));

  const variants = asArray(product.variations)
    .filter(isRecord)
    .map((variation): Variant => {
      const values = asArray(variation.attributes).filter(isRecord);
      const termName = (pattern: RegExp, list: Record<string, unknown>[]) => {
        const slug = values.find((v) => pattern.test(String(v.name)))?.value;
        return list.find((term) => term.slug === slug)?.name;
      };
      return {
        size: normalizeSize(termName(SIZE_OPTION_NAME, sizeTerms)),
        color: cleanText(termName(COLOR_OPTION_NAME, colorTerms)),
      };
    })
    .filter((v) => v.size || v.color);

  return { sizes, variants };
}

/** Atributos do formulário na página e Store API pública do WooCommerce */
export const woocommerce: PlatformReader = {
  layer: 'woocommerce',
  matches: (page) => /woocommerce|wp-content\/plugins\/woo/i.test(page.html),
  fromHtml: htmlVariants,

  async fromApi(page, getJson): Promise<PartialProduct> {
    const slug = page.url.pathname.replace(/\/+$/, '').split('/').pop();
    if (!slug) return {};
    const data = await getJson(
      `${page.url.origin}/wp-json/wc/store/products?slug=${encodeURIComponent(slug)}`,
    );
    const product = asArray(data)
      .filter(isRecord)
      // A variação tem o mesmo slug do produto e costuma vir antes dele
      .find((p) => p.type !== 'variation' && (p.slug === undefined || p.slug === slug));
    if (!product) return {};

    const prices = isRecord(product.prices) ? product.prices : {};
    const range = isRecord(prices.price_range) ? prices.price_range : {};
    const minorUnit = Number(prices.currency_minor_unit ?? 2);
    // Produto com variações vale "a partir de"
    const amount = Number(range.min_amount ?? prices.price) / 10 ** minorUnit;

    return {
      name: cleanText(product.name),
      description: cleanText(product.description) ?? cleanText(product.short_description),
      priceCents: parsePriceToCents(amount),
      priceVaries: range.min_amount !== range.max_amount,
      currency: typeof prices.currency_code === 'string' ? prices.currency_code : undefined,
      images: asArray(product.images)
        .filter(isRecord)
        .map((image) => absoluteUrl(image.src, page.url))
        .filter((image): image is string => Boolean(image)),
      ...apiOptions(product),
    };
  },
};
