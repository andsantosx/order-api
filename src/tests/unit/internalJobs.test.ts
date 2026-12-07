import { TestDataSource } from '../test-data-source';
jest.mock('../../data-source', () => ({
  AppDataSource: TestDataSource,
}));

import request from 'supertest';
import app from '../../app';
import { env } from '../../config/env';
import { trackBackgroundTask } from '../../utils/backgroundTasks';
import { OrderExpirationJob } from '../../api/jobs/OrderExpirationJob';
import { CartAbandonmentJob } from '../../api/jobs/CartAbandonmentJob';
import { CheckoutAbandonmentJob } from '../../api/jobs/CheckoutAbandonmentJob';

const SECRET = 'segredo-falso-de-teste-com-32-caracteres';

const call = (job: string, authorization?: string) => {
  const req = request(app).post(`/api/internal/jobs/${job}`);
  return authorization ? req.set('Authorization', authorization) : req;
};

describe('POST /api/internal/jobs/:job', () => {
  const originalSecret = env.CRON_SECRET;
  let jobs: Record<string, jest.SpyInstance>;

  beforeEach(() => {
    env.CRON_SECRET = SECRET;
    jobs = {
      'order-expiration': jest
        .spyOn(OrderExpirationJob, 'checkExpirations')
        .mockResolvedValue(true),
      'cart-abandonment': jest
        .spyOn(CartAbandonmentJob, 'checkAbandonments')
        .mockResolvedValue(true),
      'checkout-abandonment': jest
        .spyOn(CheckoutAbandonmentJob, 'checkAbandonments')
        .mockResolvedValue(true),
    };
  });

  afterEach(() => {
    env.CRON_SECRET = originalSecret;
    jest.restoreAllMocks();
  });

  const expectNoJobRan = () =>
    Object.values(jobs).forEach((job) => expect(job).not.toHaveBeenCalled());

  it('503 quando CRON_SECRET não está configurado', async () => {
    env.CRON_SECRET = undefined;

    const res = await call('order-expiration', `Bearer ${SECRET}`);

    expect(res.status).toBe(503);
    expectNoJobRan();
  });

  it.each([
    ['sem header', undefined],
    ['com token errado', 'Bearer outro-segredo-qualquer-com-32-caracteres'],
    ['sem o esquema Bearer', SECRET],
    ['com token vazio', 'Bearer '],
  ])('401 %s', async (_label, authorization) => {
    const res = await call('order-expiration', authorization);

    expect(res.status).toBe(401);
    expectNoJobRan();
  });

  it('404 para job desconhecido', async () => {
    for (const job of ['inexistente', 'toString', '__proto__']) {
      const res = await call(job, `Bearer ${SECRET}`);

      expect(res.status).toBe(404);
    }
    expectNoJobRan();
  });

  it.each(['order-expiration', 'cart-abandonment', 'checkout-abandonment'])(
    '200 executa só o job %s e responde o resultado',
    async (name) => {
      const res = await call(name, `Bearer ${SECRET}`);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ job: name, ok: true, durationMs: expect.any(Number) });
      for (const [other, spy] of Object.entries(jobs)) {
        expect(spy).toHaveBeenCalledTimes(other === name ? 1 : 0);
      }
    },
  );

  it('só responde depois do trabalho em segundo plano que o job gerou', async () => {
    let emailSent = false;
    jobs['order-expiration'].mockImplementation(async () => {
      trackBackgroundTask(
        new Promise<void>((resolve) => setTimeout(resolve, 50)).then(() => {
          emailSent = true;
        }),
      );
      return true;
    });

    await call('order-expiration', `Bearer ${SECRET}`);

    expect(emailSent).toBe(true);
  });

  it('500 com ok false quando a rotina falha', async () => {
    jobs['cart-abandonment'].mockResolvedValue(false);

    const res = await call('cart-abandonment', `Bearer ${SECRET}`);

    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ job: 'cart-abandonment', ok: false });
  });
});

describe('resultado das rotinas', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['order-expiration', () => OrderExpirationJob.checkExpirations()],
    ['cart-abandonment', () => CartAbandonmentJob.checkAbandonments()],
    ['checkout-abandonment', () => CheckoutAbandonmentJob.checkAbandonments()],
  ])('%s devolve false quando o banco falha e true quando não há trabalho', async (_name, run) => {
    const find = jest
      .spyOn(TestDataSource.manager, 'find')
      .mockRejectedValueOnce(new Error('banco fora'))
      .mockResolvedValue([]);

    await expect(run()).resolves.toBe(false);
    await expect(run()).resolves.toBe(true);
    expect(find).toHaveBeenCalledTimes(2);
  });
});
