import { PartialProduct, PlatformReader } from '../types';
import { absoluteUrl, cleanText, looksLikeSize, normalizeSize } from '../values';

/** Galeria, descrição e tamanhos da página do anúncio; o resto vem do JSON-LD */
export const mercadolivre: PlatformReader = {
  layer: 'mercadolivre',
  matches: (page) => /(^|\.)mercadoli(vre|bre)\.com(\.\w+)?$/.test(page.url.hostname),

  fromHtml(page): PartialProduct {
    const images = page.root
      .querySelectorAll('.ui-pdp-gallery__figure img, figure.ui-pdp-image img')
      .map((img) => absoluteUrl(img.getAttribute('data-zoom') ?? img.getAttribute('src'), page.url))
      .filter((image): image is string => Boolean(image));

    const sizes = page.root
      .querySelectorAll(
        '.ui-pdp-variations__picker a, .ui-pdp-size-selector a, .andes-carousel-snapped__slide a',
      )
      .map((link) =>
        normalizeSize(
          (link.getAttribute('title') || link.getAttribute('aria-label') || link.text)
            .replace(/^.*?(tamanho|numera[cç][aã]o)\s*[:-]?\s*/i, '')
            .replace(/,.*$/, ''),
        ),
      )
      .filter((size): size is string => Boolean(size) && looksLikeSize(size as string));

    return {
      name: cleanText(page.root.querySelector('h1.ui-pdp-title')?.text),
      description: cleanText(page.root.querySelector('.ui-pdp-description__content')?.innerHTML),
      images,
      sizes,
    };
  },
};
