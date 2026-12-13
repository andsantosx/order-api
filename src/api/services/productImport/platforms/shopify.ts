import { PartialProduct, PlatformReader } from '../types';
import {
  absoluteUrl,
  asArray,
  cleanText,
  isRecord,
  looksLikeSize,
  normalizeSize,
  SIZE_OPTION_NAME,
} from '../values';

/** JSON público `/products/<handle>.js`: preço já vem em centavos */
export const shopify: PlatformReader = {
  layer: 'shopify',
  matches: (page) =>
    /cdn\.shopify\.com|Shopify\.(theme|shop)|\/cdn\/shop\//.test(page.html) &&
    /\/products\/[^/]+/.test(page.url.pathname),

  async fromApi(page, getJson): Promise<PartialProduct> {
    const path = page.url.pathname.match(/^(.*\/products\/[^/]+)/)![1].replace(/\.(js|json)$/, '');
    const data = await getJson(`${page.url.origin}${path}.js`);
    if (!isRecord(data)) return {};

    const options = asArray(data.options).map((o) => (isRecord(o) ? String(o.name) : String(o)));
    const variants = asArray(data.variants).filter(isRecord);
    let sizeIndex = options.findIndex((name) => SIZE_OPTION_NAME.test(name));
    if (sizeIndex < 0) {
      // Loja com a opção sem nome ("Title"): vale se todos os valores forem tamanhos
      sizeIndex = options.findIndex((_, i) =>
        variants.every((v) => looksLikeSize(String(asArray(v.options)[i]))),
      );
    }
    const colorIndex = options.findIndex((name) => /cor|color/i.test(name));
    const list = variants.map((v) => ({
      size: sizeIndex >= 0 ? normalizeSize(asArray(v.options)[sizeIndex]) : undefined,
      color: colorIndex >= 0 ? cleanText(asArray(v.options)[colorIndex]) : undefined,
      priceCents: Number(v.price) > 0 ? Number(v.price) : undefined,
    }));
    const currency = page.html.match(/Shopify\.currency\s*=\s*\{"active":"([A-Z]{3})"/)?.[1];

    return {
      name: cleanText(data.title),
      description: cleanText(data.description),
      priceCents: Number(data.price) > 0 ? Number(data.price) : undefined,
      currency,
      images: asArray(data.images)
        .map((image) => absoluteUrl(image, page.url))
        .filter((image): image is string => Boolean(image)),
      sizes: list.map((v) => v.size).filter((size): size is string => Boolean(size)),
      variants: list.filter((v) => v.size || v.color),
    };
  },
};
