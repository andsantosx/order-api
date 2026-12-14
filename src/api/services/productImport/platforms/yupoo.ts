import { PartialProduct, PlatformReader } from '../types';
import { absoluteUrl, cleanText, parsePriceToCents } from '../values';

/** Só estes hosts recebem o Referer do álbum: a foto da Yupoo recusa quem não vem do álbum */
export const YUPOO_PHOTO_HOSTS = ['photo.yupoo.com'];

const COMMON_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
const ALBUM_PATH = /^\/albums\/\d+/;
/** Preço claro em reais; o texto do álbum é o único lugar em que o preço é procurado */
const PRICE_BRL = /(?:R\$|BRL)\s*(\d[\d.,]*)/i;
/** Outra moeda: mostra o texto achado, nunca converte */
const PRICE_OTHER = /(?:¥|￥|CNY|RMB|元|US\$|USD|(?<!R)\$)\s*\d[\d.,]*/i;
/** Um ou mais preços no começo do título, com os separadores que vêm depois */
const LEADING_PRICES =
  /^(?:(?:R\$|BRL|US\$|USD|\$|¥|￥|CNY|RMB)\s*\d[\d.,]*[\s|/:：,，;；·~\-–—]*)+/i;

export function isYupooAlbum(url: URL): boolean {
  return url.hostname.endsWith('.yupoo.com') && ALBUM_PATH.test(url.pathname);
}

/** Cabeçalhos para baixar uma foto do álbum; sem isso o host de foto recusa o pedido */
export function yupooPhotoRequest(
  image: string,
  album: string,
): { headers: Record<string, string>; userAgent: string } | undefined {
  try {
    if (!YUPOO_PHOTO_HOSTS.includes(new URL(image).hostname)) return undefined;
    if (!isYupooAlbum(new URL(album))) return undefined;
  } catch {
    return undefined;
  }
  return { headers: { Referer: album }, userAgent: COMMON_USER_AGENT };
}

/** Leitor do álbum público da Yupoo: título, descrição, todas as fotos grandes e preço em reais */
export const yupoo: PlatformReader = {
  layer: 'yupoo',
  authoritative: true,
  matches: (page) => isYupooAlbum(page.url),

  fromHtml(page): PartialProduct {
    const title = cleanText(page.root.querySelector('h1.showalbumheader__gallerytitle')?.text);
    const description = cleanText(
      page.root.querySelector('.showalbumheader__gallerysubtitle')?.text,
    );
    // data-src é o tamanho grande (big); a miniatura nunca entra
    const images = page.root.querySelectorAll('img.image__img').flatMap((img) => {
      const src = img.getAttribute('data-src') ?? img.getAttribute('data-origin-src');
      const image = absoluteUrl(src, page.url);
      return image ? [image] : [];
    });

    const text = `${title ?? ''} ${description ?? ''}`;
    const brl = text.match(PRICE_BRL);
    const priceCents = brl ? parsePriceToCents(brl[1]) : undefined;
    const other = text.match(PRICE_OTHER);
    const notes: string[] = [];
    if (!priceCents && other) notes.push(`preço em outra moeda: ${other[0]}`);
    else if (!priceCents) notes.push('o álbum não informa preço');

    return {
      // O preço do fornecedor não faz parte do nome; título só com preço fica como está
      name: title?.replace(LEADING_PRICES, '') || title,
      description,
      priceCents,
      currency: priceCents ? 'BRL' : undefined,
      images: [...new Set(images)],
      notes,
    };
  },
};
