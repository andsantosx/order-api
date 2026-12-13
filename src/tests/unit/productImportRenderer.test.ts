import type { HTTPRequest } from 'puppeteer-core';
import { extractFromUrl } from '../../api/services/productImport/extractFromUrl';
import {
  engine,
  isBrowserEnabled,
  MAX_MEMORY_TO_START,
  MAX_RENDER_MEMORY,
  renderPage,
} from '../../api/services/productImport/renderer';
import { fakeNetwork } from '../utils/fakeNetwork';

const PAGE = 'https://loja.example.com/p';
const soon = () => Date.now() + 20_000;
const MB = 1024 * 1024;

type Navigate = (load: (url: string) => Promise<'responded' | 'aborted'>) => Promise<unknown>;

/** Chromium de mentira: `navigate` faz o papel da página pedindo os recursos */
function fakeBrowser(navigate: Navigate = async () => undefined) {
  let onRequest: (request: HTTPRequest) => void = () => undefined;
  const load = (url: string) =>
    new Promise<'responded' | 'aborted'>((resolve) => {
      onRequest({
        url: () => url,
        method: () => 'GET',
        resourceType: () => 'image',
        respond: async () => resolve('responded'),
        abort: async () => resolve('aborted'),
      } as unknown as HTTPRequest);
    });
  const nothing = async () => undefined;
  const page = {
    createCDPSession: async () => ({ send: nothing }),
    setUserAgent: nothing,
    setViewport: nothing,
    setBypassServiceWorker: nothing,
    evaluateOnNewDocument: nothing,
    setRequestInterception: nothing,
    on: (_event: string, handler: typeof onRequest) => (onRequest = handler),
    goto: () => navigate(load),
    content: async () => '<html></html>',
    evaluate: async () => ({ name: '', price: '', images: [], sizes: [] }),
    url: () => PAGE,
  };
  return { newPage: async () => page, close: jest.fn(nothing), process: () => null };
}

describe('limites do navegador do import', () => {
  let network: ReturnType<typeof fakeNetwork>;
  const launch = jest.spyOn(engine, 'launch');
  const memory = jest.spyOn(engine, 'memoryBytes');
  const open = (browser: ReturnType<typeof fakeBrowser>) =>
    launch.mockResolvedValue(browser as never);

  beforeEach(() => {
    launch.mockReset();
    memory.mockReset().mockResolvedValue(200 * MB);
    network = fakeNetwork({
      'loja.example.com/p': { type: 'text/html', body: '<meta property="og:title" content="X">' },
      'loja.example.com/grande.jpg': { type: 'image/jpeg', body: Buffer.alloc(4 * MB) },
    });
  });

  afterEach(() => network.restore());

  it('vem desligado por padrão', () => {
    expect(isBrowserEnabled()).toBe(false);
  });

  it('abre um Chromium por vez e libera a vez no fim', async () => {
    let release!: () => void;
    let started!: () => void;
    const loading = new Promise<void>((resolve) => (started = resolve));
    open(
      fakeBrowser(() => {
        started();
        return new Promise<void>((resolve) => (release = resolve));
      }),
    );
    const first = renderPage(PAGE, soon());
    await loading;

    await expect(renderPage(PAGE, soon())).rejects.toMatchObject({ limit: 'busy' });
    const extraction = await extractFromUrl(PAGE, { renderer: renderPage });
    expect(extraction.missing).toContainEqual({ field: 'price', reason: 'render_failed' });
    expect(launch).toHaveBeenCalledTimes(1);

    release();
    await expect(first).resolves.toMatchObject({ html: '<html></html>' });
    open(fakeBrowser());
    await expect(renderPage(PAGE, soon())).resolves.toBeDefined();
  });

  it('não abre o Chromium com a instância já cheia de memória', async () => {
    memory.mockResolvedValue(MAX_MEMORY_TO_START + 1);

    await expect(renderPage(PAGE, soon())).rejects.toMatchObject({ limit: 'memory' });
    expect(launch).not.toHaveBeenCalled();
  });

  it('interrompe e fecha o Chromium que passa do teto de memória', async () => {
    const browser = fakeBrowser(() => {
      memory.mockResolvedValue(MAX_RENDER_MEMORY + 1);
      return new Promise(() => undefined);
    });
    open(browser);

    await expect(renderPage(PAGE, soon())).rejects.toMatchObject({ limit: 'memory' });
    expect(browser.close).toHaveBeenCalled();
  });

  it.each([
    [3, ['responded', 'responded', 'responded']],
    [5, ['responded', 'responded', 'responded', 'aborted', 'aborted']],
  ])('soma os bytes de todos os pedidos: %i fotos de 4 MB', async (total, expected) => {
    const outcomes: string[] = [];
    let finished!: () => void;
    const navigation = new Promise<void>((resolve) => (finished = resolve));
    const browser = fakeBrowser(async (load) => {
      for (let i = 0; i < total; i++) {
        outcomes.push(await load('https://loja.example.com/grande.jpg'));
      }
      finished();
    });
    open(browser);

    const result = await renderPage(PAGE, soon()).then(
      () => 'ok',
      (error: { limit: string }) => error.limit,
    );
    await navigation;

    expect(result).toBe(total > 3 ? 'bytes' : 'ok');
    expect(outcomes).toEqual(expected);
    expect(browser.close).toHaveBeenCalled();
  });
});
