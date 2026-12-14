import { Layer, PartialProduct, ProductData } from './types';

export const MAX_IMAGES = 8;

export function emptyProduct(): ProductData {
  return { images: [], sizes: [], variants: [], layers: {} };
}

const SIZING_PARAMS = /^(w|h|v|q|width|height|quality|format|fit|crop|sw|sh|im)$/i;

/** A mesma foto aparece em vários tamanhos; a chave ignora o que só muda o tamanho */
export function imageKey(image: string): string {
  const url = new URL(image);
  const mercadoLivre = url.pathname.match(/\d+-ML[A-Z]\d+_\d+/)?.[0];
  if (url.hostname.endsWith('mlstatic.com') && mercadoLivre) return mercadoLivre;

  let path = url.pathname
    .replace(/_(\d+x\d*|\d*x\d+|grande|large|medium|master|compact|small)(?=\.\w+$)/i, '')
    .replace(/(\/arquivos\/ids\/\d+)(-[^/]*)?/, '$1');
  if (/nuvemshop|tiendanube/.test(url.hostname)) path = path.replace(/-\d+-\d+(?=\.\w+$)/, '');
  for (const key of [...url.searchParams.keys()]) {
    if (SIZING_PARAMS.test(key)) url.searchParams.delete(key);
  }
  return `${path}?${url.searchParams.toString()}`;
}

/** Cada camada só completa o que as anteriores não acharam */
export function mergeProduct(target: ProductData, source: PartialProduct, layer: Layer): void {
  if (!target.name && source.name) {
    target.name = source.name;
    target.layers.name = layer;
  }
  if (!target.description && source.description) {
    target.description = source.description;
    target.layers.description = layer;
  }
  if (!target.priceCents && source.priceCents) {
    target.priceCents = source.priceCents;
    target.currency = source.currency;
    target.layers.price = layer;
  }
  target.currency ??= source.currency;
  target.priceVaries ||= source.priceVaries;

  // Fotos e tamanhos somam: os dados abertos costumam trazer só o primeiro de cada
  const known = new Set(target.images.map(imageKey));
  for (const image of source.images ?? []) {
    if (target.images.length >= MAX_IMAGES) break;
    const key = imageKey(image);
    if (known.has(key)) continue;
    known.add(key);
    target.images.push(image);
    target.layers.images ??= layer;
  }
  const sizes = new Set(target.sizes.map((s) => s.toLowerCase()));
  for (const size of source.sizes ?? []) {
    if (sizes.has(size.toLowerCase())) continue;
    sizes.add(size.toLowerCase());
    target.sizes.push(size);
    target.layers.sizes ??= layer;
  }
  if (!target.variants.length && source.variants?.length) target.variants = source.variants;
}
