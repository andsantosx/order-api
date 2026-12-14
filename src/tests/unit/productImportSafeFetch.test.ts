import zlib from 'zlib';
import { normalizeSourceUrl } from '../../api/services/productImport/normalizeUrl';
import {
  isPublicAddress,
  MAX_HTML_BYTES,
  parseSafeUrl,
  safeFetch,
  transport,
} from '../../api/services/productImport/safeFetch';
import { fakeNetwork, PUBLIC_IP } from '../utils/fakeNetwork';

let network: ReturnType<typeof fakeNetwork> | undefined;
afterEach(() => {
  network?.restore();
  network = undefined;
});

const get = (url: string, ms = 5_000) =>
  safeFetch(url, { maxBytes: MAX_HTML_BYTES, deadline: Date.now() + ms });

describe('proteção contra SSRF', () => {
  it.each([
    '0.0.0.0',
    '10.1.2.3',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '192.168.1.1',
    '224.0.0.1',
    '::',
    '::1',
    'fe80::1',
    'fc00::1',
    'fd00:ec2::254',
    '::ffff:127.0.0.1',
    '::ffff:a00:1',
    '64:ff9b::a00:1',
    '2002:7f00:1::',
  ])('recusa o endereço %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([PUBLIC_IP, '2606:4700::1111'])('aceita o endereço público %s', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it.each([
    'ftp://loja.example.com/a',
    'file:///etc/passwd',
    'data:text/html,oi',
    'https://usuario:senha@loja.example.com/',
    'https://loja.example.com:8080/',
    'http://loja.example.com:22/',
    'isso não é um link',
  ])('recusa o link %s', (url) => {
    expect(() => parseSafeUrl(url)).toThrow('INVALID_URL');
  });

  it.each([
    'http://127.0.0.1/',
    'http://2130706433/',
    'http://0x7f.1/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://169.254.169.254/latest/meta-data/',
  ])('não conecta em %s', async (url) => {
    network = fakeNetwork({});

    await expect(get(url)).rejects.toMatchObject({ code: 'BLOCKED_ADDRESS' });
    expect(network.requests).toEqual([]);
  });

  it('não conecta em um nome que resolve para rede interna', async () => {
    network = fakeNetwork({}, { 'interno.example.com': '10.0.0.5' });

    await expect(get('https://interno.example.com/')).rejects.toMatchObject({
      code: 'BLOCKED_ADDRESS',
    });
    expect(network.requests).toEqual([]);
  });

  it.each(['http://169.254.169.254/latest', 'https://interno.example.com/', 'file:///etc/passwd'])(
    'confere o redirecionamento para %s',
    async (location) => {
      network = fakeNetwork(
        { 'loja.example.com/a': { status: 302, headers: { location } } },
        { 'interno.example.com': '192.168.0.10' },
      );

      await expect(get('https://loja.example.com/a')).rejects.toMatchObject({
        code: expect.stringMatching(/BLOCKED_ADDRESS|INVALID_URL/),
      });
      expect(network.requests).toEqual(['loja.example.com/a']);
    },
  );

  it('segue no máximo 3 redirecionamentos', async () => {
    const hop = (to: string) => ({ status: 301, headers: { location: to } });
    network = fakeNetwork({
      'loja.example.com/1': hop('/2'),
      'loja.example.com/2': hop('/3'),
      'loja.example.com/3': hop('/4'),
      'loja.example.com/4': hop('/5'),
      'loja.example.com/5': { body: 'fim' },
    });

    await expect(get('https://loja.example.com/1')).rejects.toMatchObject({
      code: 'FETCH_FAILED',
    });
    expect(network.requests).toHaveLength(4);
    await expect(get('https://loja.example.com/2')).resolves.toMatchObject({ status: 200 });
  });

  it('não leva o cabeçalho extra para outro host num redirecionamento', async () => {
    const hop = (to: string) => ({ status: 302, headers: { location: to } });
    network = fakeNetwork({
      'photo.yupoo.com/a.jpg': hop('/b.jpg'),
      'photo.yupoo.com/b.jpg': hop('https://outro.example.com/c.jpg'),
      'outro.example.com/c.jpg': { body: 'fim' },
    });
    const referer = 'https://loja.x.yupoo.com/albums/1';

    await safeFetch('https://photo.yupoo.com/a.jpg', {
      maxBytes: MAX_HTML_BYTES,
      deadline: Date.now() + 5_000,
      headers: { Referer: referer },
    });

    const sent = jest
      .mocked(transport.request)
      .mock.calls.map(([, options]) => (options.headers as Record<string, string>).Referer);
    expect(sent).toEqual([referer, referer, undefined]);
  });

  it('limita o tamanho, também depois de descomprimir', async () => {
    const big = Buffer.alloc(MAX_HTML_BYTES + 1, 'a');
    network = fakeNetwork({
      'loja.example.com/grande': { body: big },
      'loja.example.com/bomba': {
        body: zlib.gzipSync(big),
        headers: { 'content-encoding': 'gzip' },
      },
    });

    await expect(get('https://loja.example.com/grande')).rejects.toMatchObject({
      code: 'TOO_LARGE',
    });
    await expect(get('https://loja.example.com/bomba')).rejects.toMatchObject({
      code: 'TOO_LARGE',
    });
  });

  it('desiste quando o tempo acaba', async () => {
    network = fakeNetwork({ 'loja.example.com/lento': { hang: true } });

    await expect(get('https://loja.example.com/lento', 100)).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
    await expect(get('https://loja.example.com/lento', -1)).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
  });

  it.each([403, 429, 503])('trata %s como bloqueio do site', async (status) => {
    network = fakeNetwork({ 'loja.example.com/a': { status } });

    await expect(get('https://loja.example.com/a')).rejects.toMatchObject({
      code: 'FETCH_BLOCKED',
    });
  });
});

describe('link normalizado', () => {
  it('ignora rastreio, âncora, ordem dos parâmetros, barra final e maiúsculas no domínio', () => {
    expect(
      normalizeSourceUrl(' HTTPS://Loja.Example.com/P/x/?b=2&utm_source=a&gclid=1&a=1#foto '),
    ).toBe('https://loja.example.com/P/x?a=1&b=2');
  });

  it('mantém parâmetros que mudam o produto', () => {
    expect(normalizeSourceUrl('https://loja.example.com/p?id=1')).not.toBe(
      normalizeSourceUrl('https://loja.example.com/p?id=2'),
    );
  });
});
