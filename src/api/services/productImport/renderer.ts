import { mkdtemp, rm } from 'fs/promises';
import os from 'os';
import path from 'path';
import { env } from '../../../config/env';
import { log } from '../../../config/logger';
import { MAX_HTML_BYTES, MAX_IMAGE_BYTES, safeFetch, USER_AGENT } from './safeFetch';
import { PartialProduct } from './types';
import { absoluteUrl, cleanText, looksLikeSize, normalizeSize, parsePriceToCents } from './values';

/**
 * Camada 3: Chromium sem tela, para páginas que só montam o produto com JavaScript.
 *
 * O navegador não tem rede própria (proxy morto): cada pedido é interceptado e respondido
 * pelo leitor seguro. Assim vale o mesmo guarda SSRF, sem brecha para troca de DNS.
 */

export const RENDER_TIMEOUT_MS = 25_000;
const MAX_REQUESTS = 120;

export interface RenderResult {
  html: string;
  /** Lido do que está visível na tela */
  dom: PartialProduct;
}

export type Renderer = (url: string, deadline: number) => Promise<RenderResult>;

export function isBrowserEnabled(): boolean {
  return env.PRODUCT_IMPORT_BROWSER === 'true';
}

/** Roda dentro da página: preço, galeria e seletor de tamanho visíveis */
const READ_VISIBLE_DOM = `(() => {
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const text = (el) => (el.textContent || '').replace(/\\s+/g, ' ').trim();
  const title = document.querySelector('h1');
  const prices = [...document.querySelectorAll('[class*="price" i], [class*="preco" i], [data-testid*="price" i], [itemprop="price"]')]
    .filter((el) => visible(el) && !el.closest('del, s, [class*="old" i], [class*="install" i], [class*="parcel" i], header, footer, aside'))
    .map(text).filter((t) => /R\\$\\s*\\d/.test(t) && t.length < 60);
  const images = [...document.querySelectorAll('img')]
    .filter((img) => visible(img) && img.naturalWidth >= 0 && img.getBoundingClientRect().width >= 250 && !img.closest('header, footer, nav, aside'))
    .map((img) => img.getAttribute('data-zoom') || img.currentSrc || img.src);
  const sizes = [...document.querySelectorAll('select, fieldset, [class*="size" i], [class*="tamanho" i], [data-testid*="size" i]')]
    .filter((box) => /tamanho|size|numera/i.test((box.getAttribute('name') || '') + ' ' + (box.id || '') + ' ' + (box.className || '') + ' ' + (box.getAttribute('data-testid') || '') + ' ' + (box.tagName === 'FIELDSET' ? text(box) : '')))
    .flatMap((box) => [...box.querySelectorAll('option, button, label, li, a')].map(text))
    .filter((t) => t && t.length <= 4);
  return { name: title ? text(title) : '', price: prices[0] || '', images, sizes };
})()`;

/** Em teste e desenvolvimento, CHROMIUM_PATH aponta para um Chromium já instalado */
async function launchBrowser(userDataDir: string) {
  const puppeteer = await import('puppeteer-core');
  const chromiumModule = (await import('@sparticuz/chromium')) as unknown as {
    default: { args: string[]; executablePath(): Promise<string>; default?: unknown };
  };
  const chromium = (chromiumModule.default.default ??
    chromiumModule.default) as (typeof chromiumModule)['default'];

  return puppeteer.launch({
    executablePath: env.CHROMIUM_PATH || (await chromium.executablePath()),
    headless: true,
    userDataDir,
    args: [
      ...(env.CHROMIUM_PATH ? [] : chromium.args),
      // Sem rede própria: o que não for interceptado morre no proxy
      '--proxy-server=127.0.0.1:9',
      '--proxy-bypass-list=<-loopback>',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--disable-background-networking',
      '--no-first-run',
    ],
  });
}

export const renderPage: Renderer = async (url, deadline) => {
  const end = Math.min(deadline, Date.now() + RENDER_TIMEOUT_MS);
  const left = () => Math.max(1, end - Date.now());
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'import-browser-'));
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const work = async (): Promise<RenderResult> => {
    browser = await launchBrowser(userDataDir);
    const page = await browser.newPage();
    const session = await page.createCDPSession();
    await session.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => undefined);
    await page.setUserAgent({ userAgent: USER_AGENT });
    await page.setViewport({ width: 1280, height: 900 });
    await page.setBypassServiceWorker(true);
    await page.evaluateOnNewDocument(
      'window.WebSocket = undefined; window.RTCPeerConnection = undefined; window.WebTransport = undefined;',
    );
    await page.setRequestInterception(true);

    let requests = 0;
    page.on('request', (request) => {
      void (async () => {
        const type = request.resourceType();
        const skip = ['media', 'font', 'websocket', 'eventsource', 'manifest', 'ping'];
        if (request.method() !== 'GET' || skip.includes(type) || ++requests > MAX_REQUESTS) {
          await request.abort();
          return;
        }
        try {
          const response = await safeFetch(request.url(), {
            maxBytes: type === 'image' ? MAX_IMAGE_BYTES : MAX_HTML_BYTES,
            deadline: end,
            anyStatus: true,
          });
          await request.respond({
            status: response.status,
            contentType: response.contentType || undefined,
            headers: { 'access-control-allow-origin': '*' },
            body: response.body,
          });
        } catch {
          await request.abort();
        }
      })().catch(() => undefined);
    });

    // Se a rede não sossegar a tempo, vale o que já foi montado
    await page
      .goto(url, { waitUntil: 'networkidle2', timeout: Math.max(1, left() - 3_000) })
      .catch((error: Error) => {
        if (error.name !== 'TimeoutError') throw error;
      });
    const html = await page.content();
    const visible = (await page.evaluate(READ_VISIBLE_DOM)) as {
      name: string;
      price: string;
      images: string[];
      sizes: string[];
    };
    return { html, dom: visibleProduct(visible, page.url()) };
  };

  try {
    return await Promise.race([
      work(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new RenderTimeoutError()), left());
      }),
    ]);
  } finally {
    clearTimeout(timer);
    await browser?.close().catch(() => log.warn('Falha ao fechar o navegador do import'));
    await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
  }
};

export class RenderTimeoutError extends Error {
  constructor() {
    super('render timeout');
    this.name = 'RenderTimeoutError';
    Object.setPrototypeOf(this, RenderTimeoutError.prototype);
  }
}

export function visibleProduct(
  visible: { name: string; price: string; images: string[]; sizes: string[] },
  pageUrl: string,
): PartialProduct {
  const base = new URL(pageUrl);
  const priceCents = parsePriceToCents(visible.price);
  return {
    name: priceCents ? cleanText(visible.name) : undefined,
    priceCents,
    currency: priceCents ? 'BRL' : undefined,
    images: visible.images
      .map((image) => absoluteUrl(image, base))
      .filter((image): image is string => Boolean(image)),
    sizes: visible.sizes
      .map(normalizeSize)
      .filter((size): size is string => Boolean(size) && looksLikeSize(size as string)),
  };
}
