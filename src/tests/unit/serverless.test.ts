import { TestDataSource } from '../test-data-source';
jest.mock('../../data-source', () => ({
  AppDataSource: TestDataSource,
}));
jest.mock('@vercel/functions', () => ({ waitUntil: jest.fn() }));

import request from 'supertest';
import { waitUntil } from '@vercel/functions';
import handler from '../../serverless';
import { domainEvents } from '../../api/domain/events/DomainEvents';
import { OrderDomainEvent } from '../../types/domain-enums';
import { trackBackgroundTask } from '../../utils/backgroundTasks';

// Os testes compartilham o estado do módulo, como invocações de uma mesma instância
describe('wrapper serverless', () => {
  let initialize: jest.SpyInstance;

  beforeAll(() => {
    initialize = jest.spyOn(TestDataSource, 'initialize');
  });

  afterAll(() => initialize.mockRestore());

  it('responde 503 se o banco não conecta', async () => {
    initialize.mockRejectedValueOnce(new Error('banco fora'));

    const res = await request(handler).get('/rota-inexistente');

    expect(res.status).toBe(503);
  });

  it('tenta de novo depois da falha e inicializa o banco uma única vez', async () => {
    initialize.mockClear();
    initialize.mockResolvedValue(TestDataSource);

    const responses = await Promise.all([
      request(handler).get('/rota-inexistente'),
      request(handler).get('/rota-inexistente'),
    ]);
    responses.push(await request(handler).get('/rota-inexistente'));

    expect(responses.map((res) => res.status)).toEqual([404, 404, 404]);
    expect(initialize).toHaveBeenCalledTimes(1);
  });

  it('registra os handlers de e-mail e analytics uma única vez', () => {
    expect(domainEvents.listenerCount(OrderDomainEvent.PAYMENT_APPROVED)).toBe(2);
  });

  it('mantém a função viva até o trabalho em segundo plano terminar', async () => {
    jest.mocked(waitUntil).mockClear();
    let finish!: () => void;
    trackBackgroundTask(new Promise<void>((resolve) => (finish = resolve)));

    await request(handler).get('/rota-inexistente');

    expect(waitUntil).toHaveBeenCalledTimes(1);
    let done = false;
    const kept = jest.mocked(waitUntil).mock.calls[0][0].then(() => (done = true));
    await new Promise((resolve) => setImmediate(resolve));
    expect(done).toBe(false);

    finish();
    await kept;
    expect(done).toBe(true);
  });
});
