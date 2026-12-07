/* global Response, RequestInit */
import { TestDataSource } from '../test-data-source';
jest.mock('../../data-source', () => ({
  AppDataSource: TestDataSource,
}));

import { inspect } from 'util';
import request from 'supertest';
import app from '../../app';
import { env } from '../../config/env';
import { log } from '../../config/logger';

const TOKEN = 'APP_USR-token-falso-do-health';

const health = () => request(app).get('/health');

describe('GET /health', () => {
  const originalToken = env.MERCADOPAGO_ACCESS_TOKEN;
  let clock = Date.now();
  let fetchMock: jest.SpyInstance;
  let warn: jest.SpyInstance;

  const answer = (status: number) =>
    fetchMock.mockImplementation(async () => new Response('corpo-do-mercado-pago', { status }));

  beforeEach(() => {
    env.MERCADOPAGO_ACCESS_TOKEN = TOKEN;
    // Cada teste começa depois de o resultado guardado ter vencido
    clock += 61_000;
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
    fetchMock = jest.spyOn(globalThis, 'fetch');
    warn = jest.spyOn(log, 'warn');
    answer(200);
  });

  afterEach(() => {
    env.MERCADOPAGO_ACCESS_TOKEN = originalToken;
    jest.restoreAllMocks();
  });

  const expectNoSecret = (res: request.Response) => {
    // inspect, e não JSON.stringify: este esconde a mensagem de um Error
    const exposed = inspect([res.body, res.headers, warn.mock.calls], { depth: 10 });
    expect(exposed).not.toContain(TOKEN);
    expect(exposed).not.toContain('corpo-do-mercado-pago');
  };

  it('200 com banco e Mercado Pago ok, usando GET autenticado', async () => {
    const res = await health();

    expect(res.status).toBe(200);
    expect(res.body.checks.database.status).toBe('ok');
    expect(res.body.checks.mercadopago.status).toBe('ok');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.mercadopago.com/v1/payment_methods',
      expect.objectContaining({ headers: { Authorization: `Bearer ${TOKEN}` } }),
    );
    expect(fetchMock.mock.calls[0][1].method).toBeUndefined();
    expectNoSecret(res);
  });

  it('429 do Mercado Pago conta como alcançável', async () => {
    answer(429);

    const res = await health();

    expect(res.status).toBe(200);
    expect(res.body.checks.mercadopago.status).toBe('ok');
  });

  it.each([400, 401, 403, 500, 503])('503 quando o Mercado Pago responde %i', async (status) => {
    answer(status);

    const res = await health();

    expect(res.status).toBe(503);
    expect(res.body.checks.mercadopago.status).toBe('error');
    expect(res.body.checks.database.status).toBe('ok');
    expectNoSecret(res);
  });

  it('503 sem vazar o token quando o fetch falha', async () => {
    // O fetch do Node repete o valor do header na mensagem quando ele é inválido
    fetchMock.mockRejectedValue(new TypeError(`"Bearer ${TOKEN}" is an invalid header value.`));

    const res = await health();

    expect(res.status).toBe(503);
    expect(res.body.checks.mercadopago.status).toBe('error');
    expect(warn).toHaveBeenCalled();
    expectNoSecret(res);
  });

  it('503 quando o Mercado Pago passa de 3 s', async () => {
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timeout = jest.spyOn(AbortSignal, 'timeout').mockImplementation(() => realTimeout(20));
    fetchMock.mockImplementation(
      (_url, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
        }),
    );

    const res = await health();

    expect(timeout).toHaveBeenCalledWith(3000);
    expect(res.status).toBe(503);
    expect(res.body.checks.mercadopago.status).toBe('error');
  });

  it('503 com o banco fora, mesmo com o Mercado Pago ok', async () => {
    jest.spyOn(TestDataSource, 'query').mockRejectedValueOnce(new Error('sem banco'));

    const res = await health();

    expect(res.status).toBe(503);
    expect(res.body.checks.database.status).toBe('error');
    expect(res.body.checks.mercadopago.status).toBe('ok');
  });

  it('chama o Mercado Pago no máximo uma vez a cada 60 s', async () => {
    await Promise.all([health(), health(), health()]);
    clock += 59_000;
    await health();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    clock += 2_000;
    answer(500);
    const res = await health();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.status).toBe(503);
  });
});
