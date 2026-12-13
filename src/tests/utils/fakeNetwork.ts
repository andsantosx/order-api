/** Rede de mentira para a importação por link: nenhum teste sai para a internet */
import { promises as dns } from 'dns';
import { EventEmitter } from 'events';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { Readable } from 'stream';
import { transport } from '../../api/services/productImport/safeFetch';

export const PUBLIC_IP = '93.184.216.34';

export interface FakeRoute {
  status?: number;
  type?: string;
  body?: string | Buffer;
  headers?: Record<string, string>;
  /** Nunca responde */
  hang?: boolean;
}

export const fixture = (name: string) =>
  fs.readFileSync(path.join(__dirname, '../fixtures/product-import', name), 'utf-8');

export const htmlRoute = (name: string): FakeRoute => ({
  type: 'text/html; charset=utf-8',
  body: fixture(name),
});

/**
 * Troca DNS e conexão. `routes` usa "host/caminho" (com query, se houver);
 * `hosts` diz o IP de cada host (padrão: público).
 */
export function fakeNetwork(routes: Record<string, FakeRoute>, hosts: Record<string, string> = {}) {
  const requests: string[] = [];

  const lookup = jest
    .spyOn(dns, 'lookup')
    .mockImplementation((async (host: string) => [
      { address: hosts[host] ?? PUBLIC_IP, family: 4 },
    ]) as never);

  const request = jest
    .spyOn(transport, 'request')
    .mockImplementation((url, options, onResponse) => {
      const key = `${url.host}${url.pathname}${url.search}`;
      requests.push(key);
      const route = routes[key] ?? { status: 404, body: '' };
      const client = new EventEmitter() as EventEmitter & { end(): void };
      client.end = () => {
        if (route.hang) {
          options.signal?.addEventListener('abort', () => client.emit('error', new Error('abort')));
          return;
        }
        const response = Readable.from([Buffer.from(route.body ?? '')]) as unknown as Record<
          string,
          unknown
        >;
        response.statusCode = route.status ?? 200;
        response.headers = { 'content-type': route.type ?? 'text/html', ...route.headers };
        onResponse(response as unknown as http.IncomingMessage);
      };
      return client as unknown as http.ClientRequest;
    });

  return {
    requests,
    restore: () => {
      lookup.mockRestore();
      request.mockRestore();
    },
  };
}
