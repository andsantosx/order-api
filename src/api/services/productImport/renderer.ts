import { mkdtemp, rm } from 'fs/promises';
import os from 'os';
import path from 'path';
import { clearInterval, setInterval } from 'timers';
import { setTimeout as delay } from 'timers/promises';
import { env } from '../../../config/env';
import { log } from '../../../config/logger';
import { processTreeBytes } from './memory';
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
/** Tudo o que um render baixa, somando todos os pedidos */
export const MAX_RENDER_BYTES = 15 * 1024 * 1024;
/** Memória da função com o Chromium (a da Vercel é de 2 GB): acima disto não começa, ou para */
export const MAX_MEMORY_TO_START = 700 * 1024 * 1024;
export const MAX_RENDER_MEMORY = 1400 * 1024 * 1024;
const MEMORY_CHECK_MS = 250;
const CLOSE_TIMEOUT_MS = 3_000;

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
async function launchBrowser(userDataDir: string, timeout: number) {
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
    timeout,
    args: [
      ...(env.CHROMIUM_PATH ? [] : chromium.args),
      // Sem rede própria: o que não for interceptado morre no proxy
      '--proxy-server=127.0.0.1:9',
      '--proxy-bypass-list=<-loopback>',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--disable-background-networking',
      '--no-first-run',
      '--js-flags=--max-old-space-size=512',
    ],
  });
}

/** Separado para os testes trocarem o navegador e a medida de memória */
export const engine = { launch: launchBrowser, memoryBytes: processTreeBytes };

type Browser = Awaited<ReturnType<typeof launchBrowser>>;

async function closeBrowser(browser: Browser): Promise<void> {
  const closed = await Promise.race([
    browser.close().then(
      () => true,
      () => false,
    ),
    delay(CLOSE_TIMEOUT_MS, false, { ref: false }),
  ]);
  if (!closed) {
    log.warn('Falha ao fechar o navegador do import');
    browser.process()?.kill('SIGKILL');
  }
}

let rendering = false;

/** Um Chromium por vez em cada instância da função */
export const renderPage: Renderer = async (url, deadline) => {
  if (rendering) throw new RenderRefusedError('busy');
  rendering = true;
  try {
    if ((await engine.memoryBytes()) > MAX_MEMORY_TO_START) throw new RenderRefusedError('memory');
    return await render(url, deadline);
  } finally {
    rendering = false;
  }
};

const render: Renderer = async (url, deadline) => {
  const end = Math.min(deadline, Date.now() + RENDER_TIMEOUT_MS);
  const left = () => Math.max(1, end - Date.now());
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'import-browser-'));

  // Estouro de tempo, bytes ou memória interrompe o render inteiro
  let failure: Error | undefined;
  let fail!: (error: Error) => void;
  const stopped = new Promise<never>((_, reject) => {
    fail = reject;
  });
  const stop = (error: Error) => {
    failure ??= error;
    fail(failure);
  };
  const timer = setTimeout(() => stop(new RenderTimeoutError()), left());
  const monitor = setInterval(() => {
    void engine.memoryBytes().then((bytes) => {
      if (bytes > MAX_RENDER_MEMORY) stop(new RenderRefusedError('memory'));
    });
  }, MEMORY_CHECK_MS);
  const launching = engine.launch(userDataDir, left());
  let downloaded = 0;
  const count = (bytes: number) => {
    downloaded += bytes;
    if (downloaded > MAX_RENDER_BYTES) stop(new RenderRefusedError('bytes'));
    if (failure) throw failure;
  };

  const work = async (): Promise<RenderResult> => {
    const browser = await launching;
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
        const refused = request.method() !== 'GET' || skip.includes(type);
        if (failure || refused || ++requests > MAX_REQUESTS) {
          await request.abort();
          return;
        }
        try {
          const response = await safeFetch(request.url(), {
            maxBytes: type === 'image' ? MAX_IMAGE_BYTES : MAX_HTML_BYTES,
            deadline: end,
            anyStatus: true,
            onBytes: count,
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
    return await Promise.race([work(), stopped]);
  } finally {
    clearTimeout(timer);
    clearInterval(monitor);
    failure ??= new Error('render finished');
    // Mesmo interrompido no meio da abertura, o navegador é fechado antes de liberar a vez
    const browser = await launching.catch(() => undefined);
    if (browser) await closeBrowser(browser);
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

/** O navegador não rodou ou foi interrompido para proteger a função */
export class RenderRefusedError extends Error {
  constructor(public readonly limit: 'busy' | 'memory' | 'bytes') {
    super(`render ${limit}`);
    this.name = 'RenderRefusedError';
    Object.setPrototypeOf(this, RenderRefusedError.prototype);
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
