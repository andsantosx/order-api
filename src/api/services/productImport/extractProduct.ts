import { parse } from 'node-html-parser';
import { emptyProduct, mergeProduct } from './merge';
import { PLATFORM_READERS } from './platforms';
import { pageTitle, readJsonLd, readMeta, readOpenGraph } from './structured';
import { readEmbeddedState } from './embedded';
import { Page, ProductData } from './types';

export function loadPage(html: string, pageUrl: string): Page {
  return { url: new URL(pageUrl), html, root: parse(html) };
}

/**
 * Extrai o produto do HTML, sem rede e sem IA.
 * Ordem: dados abertos, leitor da plataforma e estado embutido da página.
 */
export function extractProduct(
  html: string,
  pageUrl: string,
  target: ProductData = emptyProduct(),
): ProductData {
  const page = loadPage(html, pageUrl);
  // Leitor autoritativo (ex.: álbum da Yupoo) vem antes: o título e as fotos dele são os certos
  for (const reader of PLATFORM_READERS) {
    if (reader.authoritative && reader.fromHtml && reader.matches(page)) {
      mergeProduct(target, reader.fromHtml(page), reader.layer);
    }
  }
  mergeProduct(target, readJsonLd(page), 'json-ld');
  mergeProduct(target, readOpenGraph(page), 'opengraph');
  mergeProduct(target, readMeta(page), 'meta');
  for (const reader of PLATFORM_READERS) {
    if (!reader.authoritative && reader.fromHtml && reader.matches(page)) {
      mergeProduct(target, reader.fromHtml(page), reader.layer);
    }
  }
  mergeProduct(target, readEmbeddedState(page, target.name ?? pageTitle(page)), 'embedded');
  return target;
}
