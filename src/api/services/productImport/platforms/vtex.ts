import { PartialProduct, PlatformReader, Variant } from '../types';
import {
  absoluteUrl,
  asArray,
  cleanText,
  isRecord,
  normalizeSize,
  parsePriceToCents,
  SIZE_OPTION_NAME,
} from '../values';

/** API pública de catálogo da VTEX, pelo slug da página `/<slug>/p` */
export const vtex: PlatformReader = {
  layer: 'vtex',
  matches: (page) =>
    /vtexassets|vteximg|vtexcommercestable|__RUNTIME__|vtex\.js/.test(page.html) &&
    /\/[^/]+\/p\/?$/.test(page.url.pathname),

  async fromApi(page, getJson): Promise<PartialProduct> {
    const slug = page.url.pathname.match(/\/([^/]+)\/p\/?$/)![1];
    const data = await getJson(
      `${page.url.origin}/api/catalog_system/pub/products/search/${slug}/p`,
    );
    const product = asArray(data).find(isRecord);
    if (!product) return {};

    const items = asArray(product.items).filter(isRecord);
    const variants: Variant[] = items.map((item) => {
      const variation = (pattern: RegExp) => {
        const key = asArray(item.variations)
          .map(String)
          .find((name) => pattern.test(name));
        return key ? asArray(item[key])[0] : undefined;
      };
      const offer = asArray(item.sellers)
        .filter(isRecord)
        .map((seller) => seller.commertialOffer)
        .find(isRecord);
      return {
        size: normalizeSize(variation(SIZE_OPTION_NAME)),
        color: cleanText(variation(/^cor|color/i)),
        priceCents: parsePriceToCents(offer?.Price),
      };
    });
    const prices = variants.map((v) => v.priceCents).filter((p): p is number => Boolean(p));

    return {
      name: cleanText(product.productName),
      description: cleanText(product.description),
      priceCents: prices.length ? Math.min(...prices) : undefined,
      currency: prices.length ? 'BRL' : undefined,
      images: items
        .flatMap((item) => asArray(item.images).filter(isRecord))
        .map((image) => absoluteUrl(image.imageUrl, page.url))
        .filter((image): image is string => Boolean(image)),
      sizes: variants.map((v) => v.size).filter((size): size is string => Boolean(size)),
      variants: variants.filter((v) => v.size || v.color),
    };
  },
};
