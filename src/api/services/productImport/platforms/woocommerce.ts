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
      .find((p) => p.slug === undefined || p.slug === slug);
    if (!product) return {};

    const prices = isRecord(product.prices) ? product.prices : {};
    const minorUnit = Number(prices.currency_minor_unit ?? 2);
    const amount = Number(prices.price) / 10 ** minorUnit;
    const sizes = asArray(product.attributes)
      .filter(isRecord)
      .filter((a) => SIZE_OPTION_NAME.test(String(a.name)))
      .flatMap((a) => asArray(a.terms).filter(isRecord))
      .map((term) => normalizeSize(term.name))
      .filter((size): size is string => Boolean(size));

    return {
      name: cleanText(product.name),
      description: cleanText(product.description) ?? cleanText(product.short_description),
      priceCents: parsePriceToCents(amount),
      currency: typeof prices.currency_code === 'string' ? prices.currency_code : undefined,
      images: asArray(product.images)
        .filter(isRecord)
        .map((image) => absoluteUrl(image.src, page.url))
        .filter((image): image is string => Boolean(image)),
      sizes,
    };
  },
};
