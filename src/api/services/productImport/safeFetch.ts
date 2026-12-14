import { promises as dns } from 'dns';
import http from 'http';
import https from 'https';
import net from 'net';
import { Readable } from 'stream';
import { TextDecoder } from 'util';
import zlib from 'zlib';

/**
 * Leitor seguro (SSRF): todo acesso a endereço escolhido pelo admin passa por aqui.
 * Só http/https nas portas 80 e 443, só IP público, e a conexão vai para o IP já conferido.
 */

export type FetchErrorCode =
  | 'INVALID_URL'
  | 'BLOCKED_ADDRESS'
  | 'FETCH_FAILED'
  | 'FETCH_BLOCKED'
  | 'TIMEOUT'
  | 'TOO_LARGE';

export class FetchError extends Error {
  constructor(
    public readonly code: FetchErrorCode,
    public readonly status?: number,
  ) {
    super(code);
    Object.setPrototypeOf(this, FetchError.prototype);
  }
}

export const REQUEST_TIMEOUT_MS = 8_000;
export const MAX_HTML_BYTES = 3 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const MAX_URL_LENGTH = 2048;
export const USER_AGENT = 'Mozilla/5.0 (compatible; OrderImporter/1.0; +https://ordersc.com.br)';

const blockedV4 = new net.BlockList();
const blockedV6 = new net.BlockList();
const globalV6 = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local e metadata da nuvem
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blockedV4.addSubnet(address, prefix, 'ipv4');
}
// No IPv6 só o unicast global passa; isso já recusa loopback, link-local, ULA e IPv4 mapeado
globalV6.addSubnet('2000::', 3, 'ipv6');
for (const [address, prefix] of [
  ['2001::', 23], // inclui Teredo
  ['2001:db8::', 32],
  ['2002::', 16], // 6to4 embute IPv4
  ['3fff::', 20],
] as const) {
  blockedV6.addSubnet(address, prefix, 'ipv6');
}

export function isPublicAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return !blockedV4.check(address, 'ipv4');
  if (family === 6) return globalV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6');
  return false;
}

/** Confere o formato do endereço, sem resolver DNS */
export function parseSafeUrl(raw: string): URL {
  if (raw.length > MAX_URL_LENGTH) throw new FetchError('INVALID_URL');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchError('INVALID_URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new FetchError('INVALID_URL');
  if (url.username || url.password) throw new FetchError('INVALID_URL');
  if (url.port && url.port !== '80' && url.port !== '443') throw new FetchError('INVALID_URL');
  return url;
}

async function resolvePublic(url: URL): Promise<{ address: string; family: number }[]> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const family = net.isIP(host);
  let addresses: { address: string; family: number }[];
  if (family) {
    addresses = [{ address: host, family }];
  } else {
    try {
      addresses = await dns.lookup(host, { all: true });
    } catch {
      throw new FetchError('FETCH_FAILED');
    }
  }
  if (!addresses.length) throw new FetchError('FETCH_FAILED');
  if (!addresses.every((a) => isPublicAddress(a.address))) throw new FetchError('BLOCKED_ADDRESS');
  return addresses;
}

/** Separado para os testes trocarem a rede */
export const transport = {
  request(
    url: URL,
    options: http.RequestOptions,
    onResponse: (res: http.IncomingMessage) => void,
  ): http.ClientRequest {
    return (url.protocol === 'https:' ? https : http).request(url, options, onResponse);
  },
};

function send(
  url: URL,
  addresses: { address: string; family: number }[],
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<http.IncomingMessage> {
  // A conexão usa o IP que acabou de ser conferido (contra troca de DNS no meio)
  const lookup = ((
    _host: string,
    options: { all?: boolean },
    callback: (...args: unknown[]) => void,
  ) => {
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  }) as unknown as net.LookupFunction;

  return new Promise((resolve, reject) => {
    const request = transport.request(
      url,
      { method: 'GET', headers, lookup, signal, agent: false },
      resolve,
    );
    request.on('error', reject);
    request.end();
  });
}

function decompress(res: http.IncomingMessage): Readable {
  const encoding = String(res.headers['content-encoding'] ?? '').toLowerCase();
  const stream =
    encoding === 'gzip'
      ? zlib.createGunzip()
      : encoding === 'deflate'
        ? zlib.createInflate()
        : encoding === 'br'
          ? zlib.createBrotliDecompress()
          : undefined;
  if (!stream) return res;
  res.on('error', (error) => stream.destroy(error));
  return res.pipe(stream);
}

async function readBody(
  res: http.IncomingMessage,
  maxBytes: number,
  onBytes?: (bytes: number) => void,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of decompress(res)) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) throw new FetchError('TOO_LARGE');
    onBytes?.((chunk as Buffer).length);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

export interface SafeResponse {
  url: URL;
  status: number;
  contentType: string;
  body: Buffer;
}

export interface SafeFetchOptions {
  maxBytes: number;
  /** Instante (Date.now) em que todo o trabalho precisa ter acabado */
  deadline: number;
  accept?: string;
  /** Chamado a cada pedaço recebido; pode lançar para interromper (teto somado de vários pedidos) */
  onBytes?: (bytes: number) => void;
  /** Devolve 4xx/5xx em vez de lançar (o navegador precisa repassar o status) */
  anyStatus?: boolean;
  /** Cabeçalhos extras; só vão ao host pedido, nunca a um redirecionamento para outro host */
  headers?: Record<string, string>;
  /** User-Agent próprio (ex.: foto de loja que bloqueia o agente do importador) */
  userAgent?: string;
}

export async function safeFetch(rawUrl: string, options: SafeFetchOptions): Promise<SafeResponse> {
  let url = parseSafeUrl(rawUrl);
  const firstHost = url.hostname;

  for (let redirects = 0; ; redirects++) {
    const budget = Math.min(REQUEST_TIMEOUT_MS, options.deadline - Date.now());
    if (budget <= 0) throw new FetchError('TIMEOUT');
    const signal = AbortSignal.timeout(budget);
    let res: http.IncomingMessage | undefined;

    try {
      // O DNS também conta no tempo do pedido
      const addresses = await Promise.race([
        resolvePublic(url),
        new Promise<never>((_, reject) =>
          signal.addEventListener('abort', () => reject(new FetchError('TIMEOUT'))),
        ),
      ]);
      res = await send(
        url,
        addresses,
        {
          'User-Agent': options.userAgent ?? USER_AGENT,
          Accept: options.accept ?? '*/*',
          'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.5',
          'Accept-Encoding': 'gzip, deflate, br',
          ...(options.headers && url.hostname === firstHost ? options.headers : {}),
        },
        signal,
      );
      const status = res.statusCode ?? 0;

      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        if (redirects >= MAX_REDIRECTS) throw new FetchError('FETCH_FAILED', status);
        url = parseSafeUrl(new URL(res.headers.location, url).toString());
        continue;
      }
      if (!options.anyStatus) {
        if ([401, 403, 429, 503].includes(status)) throw new FetchError('FETCH_BLOCKED', status);
        if (status < 200 || status >= 300) throw new FetchError('FETCH_FAILED', status);
      }
      return {
        url,
        status,
        contentType: String(res.headers['content-type'] ?? '').toLowerCase(),
        body: await readBody(res, options.maxBytes, options.onBytes),
      };
    } catch (error) {
      if (error instanceof FetchError) throw error;
      throw new FetchError(signal.aborted ? 'TIMEOUT' : 'FETCH_FAILED');
    } finally {
      // Fecha a conexão do pedido que terminou ou foi abandonado
      res?.destroy();
    }
  }
}

/** Texto da resposta no charset que o site declarou */
export function decodeText(response: SafeResponse): string {
  const declared =
    response.contentType.match(/charset=["']?([\w-]+)/)?.[1] ??
    response.body
      .subarray(0, 4096)
      .toString('latin1')
      .match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1];
  try {
    return new TextDecoder(declared ?? 'utf-8').decode(response.body);
  } catch {
    return response.body.toString('utf-8');
  }
}
