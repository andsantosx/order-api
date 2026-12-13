import { emptyProduct, mergeProduct } from './merge';
import { PLATFORM_READERS } from './platforms';
import { extractProduct, loadPage } from './extractProduct';
import { isBrowserEnabled, Renderer, renderPage, RenderTimeoutError } from './renderer';
import { decodeText, FetchError, MAX_HTML_BYTES, safeFetch, SafeResponse } from './safeFetch';
import { ImportField, MissingEntry, MissingReason, ProductData } from './types';

export const FETCH_TOTAL_MS = 40_000;
/** Reserva para as fotos depois do navegador */
const PHOTO_RESERVE_MS = 10_000;
const MIN_RENDER_MS = 8_000;

export interface Extraction {
  data: ProductData;
  missing: MissingEntry[];
  usedBrowser: boolean;
}

export class NotHtmlError extends Error {
  constructor() {
    super('not html');
    Object.setPrototypeOf(this, NotHtmlError.prototype);
  }
}

export class NoProductError extends Error {
  constructor(public readonly blocked: boolean) {
    super('no product');
    Object.setPrototypeOf(this, NoProductError.prototype);
  }
}

const FIELDS: ImportField[] = ['name', 'price', 'description', 'images', 'sizes'];

function missingFields(data: ProductData): ImportField[] {
  const has: Record<ImportField, boolean> = {
    name: Boolean(data.name),
    price: Boolean(data.priceCents),
    description: Boolean(data.description),
    images: data.images.length > 0,
    sizes: data.sizes.length > 0,
  };
  return FIELDS.filter((field) => !has[field]);
}

/** Página de verificação antirrobô no lugar do produto */
const CHALLENGE =
  /<title>\s*(just a moment|attention required|access denied|acesso negado)|cf-chl-|px-captcha|account-verification|suspicious-traffic/i;
/** Loja normal também usa captcha em formulário: só conta se não houver produto nenhum */
const CAPTCHA = /g-recaptcha|h-captcha/i;

async function fetchHtml(url: string, deadline: number): Promise<SafeResponse> {
  const response = await safeFetch(url, {
    maxBytes: MAX_HTML_BYTES,
    deadline,
    accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
  });
  if (!/text\/html|application\/xhtml/.test(response.contentType)) throw new NotHtmlError();
  return response;
}

/** O navegador só vale a espera quando falta o essencial */
function needsBrowser(data: ProductData, html: string): boolean {
  const missing = missingFields(data);
  if (missing.some((f) => f === 'name' || f === 'price' || f === 'images')) return true;
  return missing.includes('sizes') && /\b(tamanhos?|sizes?|numera[cç][aã]o)\b/i.test(html);
}

export async function extractFromUrl(
  url: string,
  options: { deadline?: number; renderer?: Renderer | null } = {},
): Promise<Extraction> {
  const deadline = options.deadline ?? Date.now() + FETCH_TOTAL_MS;
  const renderer =
    options.renderer === undefined ? (isBrowserEnabled() ? renderPage : null) : options.renderer;

  const response = await fetchHtml(url, deadline);
  const pageUrl = response.url.toString();
  const html = decodeText(response);
  const data = extractProduct(html, pageUrl);
  let failure: MissingReason | undefined;
  let usedBrowser = false;

  // Camada 2 pela rede: JSON público da plataforma, só se faltar algo
  if (missingFields(data).length > 0) {
    const page = loadPage(html, pageUrl);
    for (const reader of PLATFORM_READERS) {
      if (!reader.fromApi || !reader.matches(page)) continue;
      try {
        const partial = await reader.fromApi(page, async (apiUrl) => {
          const json = await safeFetch(apiUrl, {
            maxBytes: MAX_HTML_BYTES,
            deadline,
            accept: 'application/json',
          });
          return JSON.parse(decodeText(json)) as unknown;
        });
        mergeProduct(data, partial, reader.layer);
      } catch (error) {
        // Uma API fechada não derruba o import: segue com o que já foi lido
        if (error instanceof FetchError && error.code === 'FETCH_BLOCKED') {
          failure = 'blocked_by_site';
        } else if (error instanceof FetchError && error.code === 'TIMEOUT') {
          failure = 'timeout';
        }
      }
    }
  }

  // Camada 3
  if (renderer && needsBrowser(data, html)) {
    const renderDeadline = deadline - PHOTO_RESERVE_MS;
    if (renderDeadline - Date.now() < MIN_RENDER_MS) {
      failure ??= 'timeout';
    } else {
      usedBrowser = true;
      try {
        const rendered = await renderer(pageUrl, renderDeadline);
        const fromPage = extractProduct(rendered.html, pageUrl, emptyProduct());
        mergeProduct(data, fromPage, 'browser');
        mergeProduct(data, rendered.dom, 'browser');
      } catch (error) {
        failure = error instanceof RenderTimeoutError ? 'timeout' : 'render_failed';
      }
    }
  }

  const challenge = CHALLENGE.test(html) && !data.priceCents;
  if (!data.name) {
    throw new NoProductError(challenge || CAPTCHA.test(html) || failure === 'blocked_by_site');
  }

  const reason: MissingReason = challenge ? 'blocked_by_site' : (failure ?? 'not_found');
  return {
    data,
    usedBrowser,
    missing: missingFields(data).map((field) => ({ field, reason })),
  };
}
