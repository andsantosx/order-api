import { Page, PartialProduct, PlatformReader } from '../types';
import { readAssignment } from '../embedded';
import {
  absoluteUrl,
  asArray,
  cleanText,
  isRecord,
  looksLikeSize,
  normalizeSize,
  parseJson,
  parsePriceToCents,
} from '../values';

const IMAGE_PATH = /\.(jpe?g|png|webp|gif)$/i;

/** A galeria também tem miniaturas com href="#" e botões de compartilhar */
function galleryImages({ root, url }: Page): string[] {
  const links = root.querySelectorAll(
    '[data-store^="product-image"] a[href], a.js-product-slide-link',
  );
  const images = links.flatMap((link) => {
    const href = link.getAttribute('href') ?? '';
    const image = href.startsWith('#') ? undefined : absoluteUrl(href, url);
    if (!image) return [];
    const { hostname, pathname } = new URL(image);
    const isImage =
      link.classList.contains('js-product-slide-link') ||
      IMAGE_PATH.test(pathname) ||
      hostname.endsWith('.mitiendanube.com');
    return isImage ? [image] : [];
  });
  return [...new Set(images)];
}

/** `LS.variants` / `data-variants` que o tema da Nuvemshop deixa na página */
export const nuvemshop: PlatformReader = {
  layer: 'nuvemshop',
  matches: (page) =>
    /nuvemshop|tiendanube|LS\.(product|variants|store)|lojavirtualnuvem/i.test(page.html),

  fromHtml(page): PartialProduct {
    const attribute = page.root.querySelector('[data-variants]')?.getAttribute('data-variants');
    const variants = asArray(readAssignment(page.html, 'LS.variants') ?? parseJson(attribute))
      .filter(isRecord)
      .map((v) => {
        const options = [v.option0, v.option1, v.option2]
          .map((option) => normalizeSize(option))
          .filter((option): option is string => Boolean(option));
        const size = options.find(looksLikeSize);
        return {
          size,
          color: options.find((option) => option !== size),
          priceCents: parsePriceToCents(v.price_number ?? v.price_short),
          image: absoluteUrl(v.image_url, page.url),
        };
      });
    const product = readAssignment(page.html, 'LS.product');
    const prices = variants.map((v) => v.priceCents).filter((p): p is number => Boolean(p));
    return {
      name: isRecord(product) ? cleanText(product.name) : undefined,
      priceCents: prices.length ? Math.min(...prices) : undefined,
      images: [...galleryImages(page), ...variants.map((v) => v.image)].filter(
        (image): image is string => Boolean(image),
      ),
      sizes: variants.map((v) => v.size).filter((size): size is string => Boolean(size)),
      variants: variants
        .filter((v) => v.size || v.color)
        .map(({ size, color, priceCents }) => ({ size, color, priceCents })),
    };
  },
};
