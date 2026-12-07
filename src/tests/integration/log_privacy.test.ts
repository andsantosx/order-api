import { TestDataSource } from '../test-data-source';
jest.mock('../../data-source', () => ({
  AppDataSource: TestDataSource,
}));

import { inspect } from 'util';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../../app';
import { env } from '../../config/env';
import { log } from '../../config/logger';
import { User } from '../../api/entities/User';
import { Product } from '../../api/entities/Product';
import { Size } from '../../api/entities/Size';
import { EmailVerification } from '../../api/entities/EmailVerification';

// Valores fictícios
const CPF = '11144477735';
const EMAIL = 'busca.sigilosa@example.com';

describe('logs sem dados pessoais', () => {
  let logs: jest.SpyInstance[];

  const repo = <T extends object>(entity: new () => T) => TestDataSource.getRepository(entity);

  const written = () =>
    inspect(
      logs.map((spy) => spy.mock.calls),
      { depth: 20, maxStringLength: null, maxArrayLength: null },
    );

  beforeEach(() => {
    logs = (['info', 'warn', 'error', 'debug', 'http'] as const).map((level) =>
      jest.spyOn(log, level),
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it('checkout com CPF já cadastrado: 409 sem o CPF no log', async () => {
    await repo(User).save({
      name: 'Dona do Documento',
      email: 'dona.documento@example.com',
      passwordHash: 'hash-ficticio',
      document: CPF,
    });
    await repo(EmailVerification).save({
      email: 'novo.comprador@example.com',
      code: '123456',
      expiresAt: new Date(Date.now() + 60_000),
      isVerified: true,
    });
    const product = await repo(Product).findOneByOrFail({ name: 'Nike Air Force 1' });
    const [size] = await repo(Size).find({ take: 1 });

    const res = await request(app)
      .post('/api/orders')
      .send({
        guestEmail: 'novo.comprador@example.com',
        guestName: 'Novo Comprador',
        guestCpf: CPF,
        phone: '11999998888',
        acceptedTerms: true,
        items: [{ productId: product.id, quantity: 1, size: size.id }],
        shippingAddress: {
          street: 'Rua do Pedido',
          number: '1',
          city: 'Cidade',
          state: 'SP',
          zipCode: '12345-678',
        },
      });

    expect(res.status).toBe(409);
    expect(logs[1]).toHaveBeenCalledWith('Violação de chave única no banco de dados', {
      constraint: expect.any(String),
      path: expect.any(String),
    });
    expect(written()).not.toContain(CPF);
  });

  it.each([
    ['busca do admin', `/api/orders?search=${CPF}&email=${EMAIL}`, '/api/orders'],
    [
      'parâmetro inválido',
      `/api/coupons/validate?code=${CPF}&email=${EMAIL}`,
      '/api/coupons/validate',
    ],
  ])('log HTTP sem a query: %s', async (_case, url, path) => {
    const token = jwt.sign({ userId: 'ficticio', email: 'a@example.com' }, env.JWT_SECRET);

    await request(app).get(url).set('Authorization', `Bearer ${token}`);

    expect(logs[4]).toHaveBeenCalledWith(
      'GET',
      path,
      expect.any(Number),
      expect.any(Number),
      expect.anything(),
    );
    expect(written()).not.toContain(CPF);
    expect(written()).not.toContain(EMAIL);
  });
});
