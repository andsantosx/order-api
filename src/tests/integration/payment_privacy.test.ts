import { TestDataSource } from '../test-data-source';
jest.mock('../../data-source', () => ({
  AppDataSource: TestDataSource,
}));

const mockCreate = jest.fn();
jest.mock('mercadopago', () => ({
  MercadoPagoConfig: class {},
  Payment: class {
    create = (args: unknown) => mockCreate(args);
    get = jest.fn();
  },
  PaymentRefund: class {
    create = jest.fn();
  },
}));

import { inspect } from 'util';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { v4 as uuid } from 'uuid';
import app from '../../app';
import { env } from '../../config/env';
import { log } from '../../config/logger';
import { errorHandler } from '../../api/middlewares/errorHandler';
import { User } from '../../api/entities/User';
import { Order } from '../../api/entities/Order';
import { OrderItem } from '../../api/entities/OrderItem';
import { ShippingAddress } from '../../api/entities/ShippingAddress';
import { Product } from '../../api/entities/Product';

// Valores fictícios
const PAYER = {
  email: 'pagador.sigiloso@example.com',
  firstName: 'Beltrano',
  lastName: 'Reservado',
  identification: { type: 'CPF', number: '11144477735' },
};
const CARD_TOKEN = 'token-de-cartao-sigiloso';
const STREET = 'Rua do Pagamento Reservado';

const PIX_RESULT = {
  id: 987,
  status: 'pending',
  status_detail: 'pending_waiting_transfer',
  payment_method_id: 'pix',
  date_of_expiration: '2030-01-01T00:00:00.000-03:00',
  payer: { email: PAYER.email, identification: PAYER.identification },
  additional_info: { payer: { address: { street_name: STREET } } },
  transaction_details: { financial_institution: 'banco' },
  point_of_interaction: {
    transaction_data: {
      qr_code: 'pix-copia-e-cola',
      qr_code_base64: 'aW1hZ2Vt',
      ticket_url: 'https://example.com/pix',
      bank_info: { payer: { long_name: 'Beltrano Reservado' } },
    },
  },
};

describe('POST /api/payments/process: dados pessoais', () => {
  let product: Product;
  let logs: jest.SpyInstance[];
  let ip = 0;
  let seq = 0;

  const repo = <T extends object>(entity: new () => T) => TestDataSource.getRepository(entity);

  const newOrder = async () => {
    const owner = await repo(User).save({
      name: 'Dona da Conta',
      email: `pagamento${++seq}@example.com`,
      passwordHash: 'hash-ficticio',
    });
    const order = await repo(Order).save({
      user: owner,
      guestEmail: owner.email,
      totalAmount: 19900,
      currency: 'BRL',
      idempotencyKey: uuid(),
      statusId: 1,
    });
    await repo(OrderItem).save({
      order,
      product,
      quantity: 1,
      size: '38',
      unitPrice: 19900,
      totalPrice: 19900,
    });
    await repo(ShippingAddress).save({
      order,
      street: STREET,
      number: '10',
      neighborhood: 'Bairro',
      city: 'Cidade',
      state: 'SP',
      zipCode: '01310-100',
    });
    return { order, owner };
  };

  const pay = (body: object, viewer?: User) => {
    const req = request(app)
      .post('/api/payments/process')
      .set('X-Forwarded-For', `203.0.113.${++ip}`)
      .send(body);
    if (!viewer) return req;
    const token = jwt.sign({ userId: viewer.id, email: viewer.email }, env.JWT_SECRET);
    return req.set('Authorization', `Bearer ${token}`);
  };

  const expectNothingPersonalInLogs = () => {
    const written = inspect(
      logs.map((spy) => spy.mock.calls),
      { depth: 20, maxStringLength: null, maxArrayLength: null },
    );
    for (const secret of [CARD_TOKEN, PAYER.identification.number, PAYER.email, STREET]) {
      expect(written).not.toContain(secret);
    }
  };

  beforeAll(async () => {
    product = (await repo(Product).findOneBy({ name: 'Nike Air Force 1' }))!;
  });

  beforeEach(() => {
    mockCreate.mockReset().mockResolvedValue(PIX_RESULT);
    logs = (['info', 'warn', 'error', 'debug'] as const).map((level) => jest.spyOn(log, level));
  });

  afterEach(() => jest.restoreAllMocks());

  it.each(['dono logado', 'convidado'])(
    '%s com payer: mesmo envio ao Mercado Pago',
    async (who) => {
      const { order, owner } = await newOrder();

      const res = await pay(
        {
          orderId: order.id,
          paymentMethodId: 'visa',
          token: CARD_TOKEN,
          installments: 2,
          payer: PAYER,
        },
        who === 'dono logado' ? owner : undefined,
      );

      expect(res.status).toBe(201);
      const address = {
        zip_code: '01310100',
        street_name: STREET,
        street_number: '10',
      };
      expect(mockCreate).toHaveBeenCalledWith({
        body: {
          transaction_amount: 199,
          description: `Pedido #${order.id.slice(-6)} - Ordersc`,
          payment_method_id: 'visa',
          external_reference: order.id,
          notification_url: process.env.MERCADOPAGO_WEBHOOK_URL,
          statement_descriptor: 'ORDERSC PAY',
          payer: {
            email: PAYER.email,
            first_name: PAYER.firstName,
            last_name: PAYER.lastName,
            identification: PAYER.identification,
            address: { ...address, neighborhood: 'Bairro', city: 'Cidade', federal_unit: 'SP' },
          },
          additional_info: {
            items: [
              {
                id: product.id,
                title: product.name,
                description: product.name,
                category_id: 'others',
                quantity: 1,
                unit_price: 199,
              },
            ],
            payer: {
              first_name: PAYER.firstName,
              last_name: PAYER.lastName,
              registration_date: owner.createdAt.toISOString(),
              phone: undefined,
              address,
            },
          },
          metadata: { order_id: order.id, device_id: '' },
          installments: 2,
          token: CARD_TOKEN,
          issuer_id: undefined,
        },
        requestOptions: { idempotencyKey: expect.stringContaining(`order_${order.id}_`) },
      });
      expectNothingPersonalInLogs();
    },
  );

  it.each([
    ['sem payer', undefined],
    ['sem CPF', { email: PAYER.email }],
  ])('anônimo %s: 400 PAYER_REQUIRED sem chamar o Mercado Pago', async (_case, payer) => {
    const { order } = await newOrder();

    const res = await pay({ orderId: order.id, paymentMethodId: 'pix', payer });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      status: 'error',
      message: 'Informe nome, e-mail e CPF do pagador.',
      code: 'PAYER_REQUIRED',
    });
    expect(mockCreate).not.toHaveBeenCalled();
    expectNothingPersonalInLogs();
  });

  it('Pix: devolve só os campos da lista, sem raw, payer ou additional_info', async () => {
    const { order } = await newOrder();

    const res = await pay({ orderId: order.id, paymentMethodId: 'pix', payer: PAYER });

    expect(res.body).toEqual({
      id: 987,
      status: 'pending',
      statusDetail: 'pending_waiting_transfer',
      paymentMethodId: 'pix',
      dateOfExpiration: '2030-01-01T00:00:00.000-03:00',
      qrCode: 'pix-copia-e-cola',
      qrCodeBase64: 'aW1hZ2Vt',
      ticketUrl: 'https://example.com/pix',
    });
  });

  it('boleto: linha digitável e link', async () => {
    mockCreate.mockResolvedValue({
      id: 988,
      status: 'pending',
      payment_method_id: 'bolbradesco',
      barcode: { content: 'codigo-de-barras' },
      transaction_details: {
        digitable_line: 'linha-digitavel',
        external_resource_url: 'https://example.com/boleto',
      },
    });
    const { order } = await newOrder();

    const res = await pay({ orderId: order.id, paymentMethodId: 'bolbradesco', payer: PAYER });

    expect(res.body).toEqual({
      id: 988,
      status: 'pending',
      paymentMethodId: 'bolbradesco',
      barcode: 'linha-digitavel',
      ticketUrl: 'https://example.com/boleto',
    });
  });

  it('erro do Mercado Pago não leva dados do pagador para o log', async () => {
    mockCreate.mockRejectedValue({
      status: 400,
      message: `invalid payer ${PAYER.email}`,
      cause: [{ code: 2067, description: `CPF ${PAYER.identification.number} inválido` }],
    });
    const { order } = await newOrder();

    const res = await pay({ orderId: order.id, paymentMethodId: 'pix', payer: PAYER });

    expect(res.status).toBe(400);
    expect(logs[2]).toHaveBeenCalledWith('[PaymentService] Payment failure', {
      orderId: order.id,
      statusCode: 400,
      errorCodes: [2067],
    });
    expectNothingPersonalInLogs();
  });

  it('erro inesperado registra só os nomes dos campos do corpo', () => {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const req = {
      path: '/process',
      method: 'POST',
      body: { payer: PAYER, formData: { token: CARD_TOKEN }, shippingAddress: { street: STREET } },
    };

    errorHandler(new Error('falha'), req as never, res as never, jest.fn());

    expect(logs[2]).toHaveBeenCalledWith(
      'Erro não tratado',
      expect.objectContaining({ bodyFields: ['payer', 'formData', 'shippingAddress'] }),
    );
    expectNothingPersonalInLogs();
  });
});
