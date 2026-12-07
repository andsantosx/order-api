import { TestDataSource } from '../test-data-source';
jest.mock('../../data-source', () => ({
  AppDataSource: TestDataSource,
}));

import request from 'supertest';
import jwt from 'jsonwebtoken';
import { v4 as uuid } from 'uuid';
import app from '../../app';
import { env } from '../../config/env';
import { User } from '../../api/entities/User';
import { Order } from '../../api/entities/Order';
import { OrderItem } from '../../api/entities/OrderItem';
import { ShippingAddress } from '../../api/entities/ShippingAddress';
import { OrderStatusHistory } from '../../api/entities/OrderStatusHistory';
import { Product } from '../../api/entities/Product';
import { Coupon } from '../../api/entities/Coupon';
import { Size } from '../../api/entities/Size';
import { EmailVerification } from '../../api/entities/EmailVerification';
import { ChangedByRole } from '../../types/domain-enums';

// Valores fictícios que não podem aparecer para quem não é o dono
const PERSONAL = {
  name: 'Fulana Sigilosa',
  accountPhone: '11955554444',
  orderPhone: '11933332222',
  guestEmail: 'contato.sigiloso@example.com',
  street: 'Rua Muito Reservada',
  zipCode: '01310-100',
  customName: 'APELIDO',
  adminNote: 'anotacao-interna-do-admin',
  ipAddress: '198.51.100.77',
  userAgent: 'navegador-sigiloso',
};

const ORDER_KEYS = [
  'cancelledAt',
  'cardLastFour',
  'coupon',
  'couponCode',
  'createdAt',
  'currency',
  'deliveredAt',
  'discountAmount',
  'id',
  'installments',
  'items',
  'paymentId',
  'paymentMethod',
  'restricted',
  'shippedAt',
  'status',
  'statusHistory',
  'statusId',
  'totalAmount',
  'trackingCode',
  'trackingUrl',
];

describe('visão do pedido conforme quem pede', () => {
  let product: Product;
  let size: Size;
  let coupon: Coupon;
  let seq = 0;

  const repo = <T extends object>(entity: new () => T) => TestDataSource.getRepository(entity);

  const newUser = (data: Partial<User> = {}) =>
    repo(User).save({
      name: `Pessoa ${++seq}`,
      email: `visao${seq}@example.com`,
      passwordHash: 'hash-ficticio',
      ...data,
    });

  const bearer = (user: User) =>
    `Bearer ${jwt.sign({ userId: user.id, email: user.email, isAdmin: user.isAdmin }, env.JWT_SECRET)}`;

  const get = (path: string, viewer?: User) => {
    const req = request(app).get(`/api/orders/${path}`);
    return viewer ? req.set('Authorization', bearer(viewer)) : req;
  };

  // Pedido com todos os dados pessoais preenchidos
  const newOrder = async (owner?: User) => {
    const order = await repo(Order).save({
      user: owner,
      guestEmail: PERSONAL.guestEmail,
      phone: PERSONAL.orderPhone,
      ipAddress: PERSONAL.ipAddress,
      userAgent: PERSONAL.userAgent,
      fbp: 'fb.1.sigiloso',
      fbc: 'fb.1.clique',
      gaClientId: 'ga-sigiloso',
      totalAmount: 19900,
      discountAmount: 100,
      currency: 'BRL',
      idempotencyKey: uuid(),
      statusId: 1,
      paymentId: '123456789',
      paymentMethod: 'pix',
      trackingCode: 'BR123',
      trackingUrl: 'https://example.com/rastreio',
      coupon,
      couponCode: coupon.code,
    });
    await repo(OrderItem).save({
      order,
      product,
      quantity: 1,
      size: size.name,
      unitPrice: 20000,
      totalPrice: 20000,
      customName: PERSONAL.customName,
    });
    await repo(ShippingAddress).save({
      order,
      street: PERSONAL.street,
      number: '10',
      city: 'Cidade',
      state: 'SP',
      zipCode: PERSONAL.zipCode,
    });
    const history = (changedByRole: ChangedByRole, notes: string, changedById?: string) =>
      repo(OrderStatusHistory).save({
        orderId: order.id,
        fromStatusId: 1,
        toStatusId: 2,
        changedByRole,
        notes,
        changedById,
      });
    await history(ChangedByRole.PAYMENT_GATEWAY, 'Sistema: Recusado - Saldo insuficiente');
    await history(ChangedByRole.ADMIN, PERSONAL.adminNote, owner?.id);
    await history(ChangedByRole.SYSTEM, 'Pedido criado');
    return order;
  };

  const newOwner = () =>
    newUser({
      name: PERSONAL.name,
      document: String(90000000000 + seq),
      phone: PERSONAL.accountPhone,
    });

  const expectNothingPersonal = (body: unknown, owner?: User) => {
    const json = JSON.stringify(body);
    const secrets = [...Object.values(PERSONAL), owner?.email, owner?.document, owner?.id];
    for (const secret of secrets.filter(Boolean)) {
      expect(json).not.toContain(secret as string);
    }
  };

  const expectRestrictedHistory = (history: Record<string, unknown>[]) => {
    const base = ['changedByRole', 'createdAt', 'fromStatusId', 'id', 'toStatusId'];
    expect(history).toHaveLength(3);
    for (const entry of history) {
      const gateway = entry.changedByRole === ChangedByRole.PAYMENT_GATEWAY;
      expect(Object.keys(entry).sort()).toEqual(gateway ? [...base, 'notes'].sort() : base);
      if (gateway) expect(entry.notes).toBe('Sistema: Recusado - Saldo insuficiente');
    }
  };

  const expectRestricted = (order: Record<string, unknown>, owner?: User) => {
    expect(order.restricted).toBe(true);
    expect(Object.keys(order).filter((key) => !ORDER_KEYS.includes(key))).toEqual([]);
    expectNothingPersonal(order, owner);
  };

  beforeAll(async () => {
    product = (await repo(Product).findOneBy({ name: 'Nike Air Force 1' }))!;
    size = (await repo(Size).findOneBy({ name: '38' }))!;
    coupon = await repo(Coupon).save({
      code: 'VISAO10',
      discountPercentage: 10,
      maxUsesPerUser: 9,
    });
  });

  describe('GET /api/orders/:id e /history', () => {
    it.each(['sem login', 'com token inválido'])(
      'pedido de conta %s: visão restrita',
      async (who) => {
        const owner = await newOwner();
        const { id } = await newOrder(owner);
        const send = (path: string) =>
          who === 'sem login' ? get(path) : get(path).set('Authorization', 'Bearer invalido');

        const res = await send(id);
        const history = await send(`${id}/history`);

        expect(res.status).toBe(200);
        expectRestricted(res.body, owner);
        expect(history.status).toBe(200);
        expectRestrictedHistory(history.body);
        expectNothingPersonal(history.body, owner);
      },
    );

    it('traz o que a tela precisa para acompanhar e pagar', async () => {
      const { id } = await newOrder(await newOwner());

      const { body } = await get(id);

      expect(Object.keys(body).sort()).toEqual(ORDER_KEYS.filter((key) => body[key] !== undefined));
      expect(body).toMatchObject({
        id,
        statusId: 1,
        status: { id: 1, name: 'PENDING', label: 'Pendente' },
        currency: 'BRL',
        totalAmount: 19900,
        discountAmount: 100,
        couponCode: 'VISAO10',
        coupon: { code: 'VISAO10', discountPercentage: 10 },
        paymentId: '****6789',
        paymentMethod: 'pix',
        trackingCode: 'BR123',
        trackingUrl: 'https://example.com/rastreio',
      });
      expect(Object.keys(body.coupon)).toEqual(['code', 'discountPercentage']);
      expect(body.items).toEqual([
        {
          id: expect.any(String),
          quantity: 1,
          size: '38',
          unitPrice: 20000,
          totalPrice: 20000,
          product: { id: product.id, name: product.name, images: expect.any(Array) },
        },
      ]);
      expectRestrictedHistory(body.statusHistory);
    });

    it('pedido sem conta: visão restrita sem login ou logado', async () => {
      const { id } = await newOrder();

      for (const viewer of [undefined, await newUser()]) {
        const res = await get(id, viewer);
        const history = await get(`${id}/history`, viewer);

        expect(res.status).toBe(200);
        expectRestricted(res.body);
        expectRestrictedHistory(history.body);
      }
    });

    it.each(['dono', 'admin'])('%s vê o pedido completo', async (who) => {
      const owner = await newOwner();
      const { id } = await newOrder(owner);
      const viewer = who === 'dono' ? owner : await newUser({ isAdmin: true });

      const res = await get(id, viewer);
      const history = await get(`${id}/history`, viewer);

      expect(res.status).toBe(200);
      expect(res.body.restricted).toBeUndefined();
      expect(res.body.user.name).toBe(PERSONAL.name);
      expect(res.body.shippingAddress[0].street).toBe(PERSONAL.street);
      expect(res.body.guestEmail).toBe(PERSONAL.guestEmail);
      expect(JSON.stringify(history.body)).toContain(PERSONAL.adminNote);
    });

    it('outro usuário em pedido de conta recebe 403', async () => {
      const { id } = await newOrder(await newOwner());
      const other = await newUser();

      expect((await get(id, other)).status).toBe(403);
      expect((await get(`${id}/history`, other)).status).toBe(403);
    });

    it('a visão restrita não abre o cancelamento de pedido sem conta', async () => {
      const { id } = await newOrder();

      const res = await request(app)
        .post(`/api/orders/${id}/cancel`)
        .set('Authorization', bearer(await newUser()));

      expect(res.status).toBe(403);
    });
  });

  describe('POST /api/orders', () => {
    let ip = 0;

    const create = (body: object, viewer?: User) => {
      const req = request(app)
        .post('/api/orders')
        .set('X-Forwarded-For', `203.0.113.${++ip}`)
        .send({
          items: [{ productId: product.id, quantity: 1, size: size.id }],
          shippingAddress: {
            street: 'Rua do Pedido',
            number: '1',
            city: 'Cidade',
            state: 'SP',
            zipCode: '12345-678',
          },
          phone: '11999998888',
          acceptedTerms: true,
          guestCpf: '11144477735',
          ...body,
        });
      return viewer ? req.set('Authorization', bearer(viewer)) : req;
    };

    it('sem login com e-mail de conta existente: nada da conta na resposta', async () => {
      const owner = await newOwner();

      const res = await create({ guestEmail: owner.email, guestName: 'Outra Pessoa' });

      expect(res.status).toBe(201);
      expect(res.body.isNewUser).toBe(false);
      expect(res.body.user).toBeUndefined();
      expect(res.headers['set-cookie']).toBeUndefined();
      expectRestricted(res.body.order, owner);
    });

    it('pedido repetido de uma conta não entrega o original a quem não fez login', async () => {
      const owner = await newOwner();
      const original = await create({}, owner);

      const res = await create({ guestEmail: owner.email });

      expect(res.body.order.id).toBe(original.body.order.id);
      expectRestricted(res.body.order, owner);
    });

    it('conta nova criada no checkout recebe o pedido completo', async () => {
      const email = `nova${++seq}@example.com`;
      await repo(EmailVerification).save({
        email,
        code: '123456',
        expiresAt: new Date(Date.now() + 60_000),
        isVerified: true,
      });

      const res = await create({
        guestEmail: email,
        guestName: 'Conta Nova',
        guestCpf: '52998224725',
      });

      expect(res.status).toBe(201);
      expect(res.body.isNewUser).toBe(true);
      expect(res.body.order.restricted).toBeUndefined();
      expect(res.body.order.user.email).toBe(email);
      expect(res.body.order.shippingAddress[0].street).toBe('Rua do Pedido');
    });

    it('logado recebe o próprio pedido completo', async () => {
      const owner = await newOwner();

      const res = await create({}, owner);

      expect(res.status).toBe(201);
      expect(res.body.order.restricted).toBeUndefined();
      expect(res.body.order.user.name).toBe(PERSONAL.name);
    });
  });
});
