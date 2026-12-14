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
import { Order, OrderStatus } from '../../api/entities/Order';
import { OrderItem } from '../../api/entities/OrderItem';
import { Product } from '../../api/entities/Product';
import { Coupon } from '../../api/entities/Coupon';

describe('GET /api/admin/stats/overview', () => {
  let admin: User;
  let customer: User;
  let ana: User;
  let bia: User;
  const products: Record<'camisa' | 'meia' | 'rascunho' | 'excluido', Product> = {} as never;
  const orders: Record<string, Order> = {};

  const repo = <T extends object>(entity: new () => T) => TestDataSource.getRepository(entity);

  const newUser = (name: string, email: string, isAdmin = false) =>
    repo(User).save({ name, email, isAdmin, passwordHash: 'hash-ficticio' });

  const bearer = (user: User) =>
    `Bearer ${jwt.sign({ userId: user.id, email: user.email, isAdmin: user.isAdmin }, env.JWT_SECRET)}`;

  const overview = (query: Record<string, string> = {}, viewer: User | null = admin) => {
    const req = request(app).get('/api/admin/stats/overview').query(query);
    return viewer ? req.set('Authorization', bearer(viewer)) : req;
  };

  const newProduct = (name: string, status: 'published' | 'draft' = 'published') =>
    repo(Product).save({ name, priceCents: 1000, currency: 'BRL', status });

  // createdAtUtc é o instante do pedido; o banco o grava no próprio fuso, como o DEFAULT now()
  const newOrder = async (
    createdAtUtc: string,
    data: {
      user: User;
      statusId: OrderStatus;
      totalAmount: number;
      paymentMethod?: string;
      coupon?: Coupon;
      discountAmount?: number;
    },
    items: Array<{ product: Product; quantity: number; totalPrice: number }> = [],
  ) => {
    const order = await repo(Order).save({
      user: data.user,
      guestEmail: data.user.email,
      totalAmount: data.totalAmount,
      currency: 'BRL',
      idempotencyKey: uuid(),
      statusId: data.statusId,
      paymentMethod: data.paymentMethod,
      couponId: data.coupon?.id,
      discountAmount: data.discountAmount ?? 0,
    });
    await TestDataSource.query(
      'UPDATE orders SET created_at = CAST($1 AS timestamptz) WHERE id = $2',
      [`${createdAtUtc}Z`, order.id],
    );
    for (const item of items) {
      await repo(OrderItem).save({
        order,
        product: item.product,
        quantity: item.quantity,
        size: 'M',
        unitPrice: Math.floor(item.totalPrice / item.quantity),
        totalPrice: item.totalPrice,
      });
    }
    return order;
  };

  beforeAll(async () => {
    // As contas são exatas: tira os pedidos e produtos do seed
    await TestDataSource.query('TRUNCATE orders, products CASCADE');

    admin = await newUser('Admin Ficticio', 'admin.painel@example.com', true);
    customer = await newUser('Cliente Comum', 'comum.painel@example.com');
    ana = await newUser('Ana Ficticia', 'ana.painel@example.com');
    bia = await newUser('Beatriz Exemplo', 'bia.painel@example.com');

    products.camisa = await newProduct('Camisa Teste');
    products.meia = await newProduct('Meia Teste');
    products.rascunho = await newProduct('Rascunho Teste', 'draft');
    products.excluido = await newProduct('Excluido Teste');

    const coupon = await repo(Coupon).save({
      code: 'TESTE10',
      discountPercentage: 10,
      maxUsesPerUser: 5,
    });

    orders.enviadoOutro = await newOrder('2026-03-08 12:00:00', {
      user: bia,
      statusId: OrderStatus.SHIPPED,
      totalAmount: 2000,
      paymentMethod: 'account_money',
    });
    orders.entreguePix = await newOrder(
      '2026-03-10 15:00:00',
      { user: ana, statusId: OrderStatus.DELIVERED, totalAmount: 10000, paymentMethod: 'pix' },
      [
        { product: products.camisa, quantity: 2, totalPrice: 8000 },
        { product: products.meia, quantity: 1, totalPrice: 2000 },
      ],
    );
    // 12/03 02:00 UTC = 11/03 23:00 em Brasília
    orders.pagoBoleto = await newOrder(
      '2026-03-12 02:00:00',
      {
        user: bia,
        statusId: OrderStatus.PAID,
        totalAmount: 5000,
        paymentMethod: 'bolbradesco',
        coupon,
        discountAmount: 500,
      },
      [{ product: products.excluido, quantity: 3, totalPrice: 5500 }],
    );
    orders.canceladoPix = await newOrder(
      '2026-03-11 12:00:00',
      { user: ana, statusId: OrderStatus.CANCELLED, totalAmount: 7000, paymentMethod: 'pix' },
      [{ product: products.meia, quantity: 9, totalPrice: 7000 }],
    );
    orders.reembolsadoCartao = await newOrder('2026-03-13 12:00:00', {
      user: ana,
      statusId: OrderStatus.REFUNDED,
      totalAmount: 3000,
      paymentMethod: 'master',
    });
    orders.pendenteCartao = await newOrder('2026-03-13 13:00:00', {
      user: ana,
      statusId: OrderStatus.PENDING,
      totalAmount: 4000,
      paymentMethod: 'master',
    });
    orders.separandoCartao = await newOrder(
      '2026-03-14 12:00:00',
      {
        user: ana,
        statusId: OrderStatus.AWAITING_SHIPMENT,
        totalAmount: 6000,
        paymentMethod: 'visa',
      },
      [{ product: products.camisa, quantity: 1, totalPrice: 6000 }],
    );
    orders.analiseSemPagamento = await newOrder('2026-03-14 13:00:00', {
      user: ana,
      statusId: OrderStatus.PROCESSING,
      totalAmount: 1000,
    });

    await repo(Product).softDelete(products.excluido.id);
  });

  const ids = (body: { recentOrders: { data: Array<{ id: string }> } }) =>
    body.recentOrders.data.map((o) => o.id);
  const idsOf = (...keys: string[]) => keys.map((k) => orders[k].id);

  it('sem filtros deixa canceladas e reembolsadas fora das contas e da lista', async () => {
    const res = await overview();

    expect(res.status).toBe(200);
    expect(res.body.period).toEqual({ from: null, to: null, timezone: 'America/Sao_Paulo' });
    expect(res.body.cards).toEqual({
      paidRevenue: 23000,
      paidOrders: 4,
      averageTicket: 5750,
      awaitingPayment: 2,
      toShip: 2,
      cancelledOrRefunded: 2,
      couponOrders: 1,
      discountTotal: 500,
      publishedProducts: 2,
      draftProducts: 1,
    });
    expect(res.body.byStatus).toEqual(
      [1, 2, 3, 4, 5, 8].map((statusId) => ({ statusId, count: 1 })),
    );
    expect(res.body.byPayment).toEqual([
      { method: 'pix', revenue: 10000, orders: 1 },
      { method: 'cartao', revenue: 6000, orders: 1 },
      { method: 'boleto', revenue: 5000, orders: 1 },
      { method: 'outro', revenue: 2000, orders: 1 },
    ]);
    // Item de produto excluído continua contando
    expect(res.body.topProducts).toEqual([
      { productId: products.camisa.id, name: 'Camisa Teste', units: 3, revenue: 14000 },
      { productId: products.excluido.id, name: 'Excluido Teste', units: 3, revenue: 5500 },
      { productId: products.meia.id, name: 'Meia Teste', units: 1, revenue: 2000 },
    ]);
    expect(ids(res.body)).toEqual(
      idsOf(
        'analiseSemPagamento',
        'separandoCartao',
        'pendenteCartao',
        'pagoBoleto',
        'entreguePix',
        'enviadoOutro',
      ),
    );
    expect(res.body.recentOrders).toMatchObject({ total: 6, page: 1, limit: 10 });
    expect(res.body.recentOrders.data[3]).toEqual({
      id: orders.pagoBoleto.id,
      customerName: 'Beatriz Exemplo',
      createdAt: '2026-03-12T02:00:00.000Z',
      totalAmount: 5000,
      statusId: 3,
      paymentMethod: 'boleto',
    });
  });

  it('no "Tudo" a série vai do primeiro pedido até hoje, com os dias zerados', async () => {
    const res = await overview();
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(
      new Date(),
    );

    expect(res.body.salesByDay.slice(0, 7)).toEqual([
      { date: '2026-03-08', revenue: 2000, orders: 1 },
      { date: '2026-03-09', revenue: 0, orders: 0 },
      { date: '2026-03-10', revenue: 10000, orders: 1 },
      { date: '2026-03-11', revenue: 5000, orders: 1 },
      { date: '2026-03-12', revenue: 0, orders: 0 },
      { date: '2026-03-13', revenue: 0, orders: 0 },
      { date: '2026-03-14', revenue: 6000, orders: 1 },
    ]);
    expect(res.body.salesByDay.at(-1).date).toBe(today);
  });

  it('from/to filtra por dia de Brasília: o pedido das 23h fica no próprio dia', async () => {
    const res = await overview({ from: '2026-03-09', to: '2026-03-11' });

    expect(res.body.period).toEqual({
      from: '2026-03-09',
      to: '2026-03-11',
      timezone: 'America/Sao_Paulo',
    });
    expect(res.body.salesByDay).toEqual([
      { date: '2026-03-09', revenue: 0, orders: 0 },
      { date: '2026-03-10', revenue: 10000, orders: 1 },
      { date: '2026-03-11', revenue: 5000, orders: 1 },
    ]);
    expect(res.body.cards).toMatchObject({ paidRevenue: 15000, cancelledOrRefunded: 1 });
    expect(ids(res.body)).toEqual(idsOf('pagoBoleto', 'entreguePix'));

    const nextDay = await overview({ from: '2026-03-12', to: '2026-03-12' });
    expect(nextDay.body.cards).toMatchObject({ paidRevenue: 0, paidOrders: 0, averageTicket: 0 });
    expect(nextDay.body.salesByDay).toEqual([{ date: '2026-03-12', revenue: 0, orders: 0 }]);
    expect(nextDay.body.topProducts).toEqual([]);
    expect(nextDay.body.recentOrders.total).toBe(0);
  });

  it('includeCancelled=true junta 6 e 7 ao conjunto sem mexer nos pagos', async () => {
    const res = await overview({ includeCancelled: 'true' });

    expect(res.body.cards).toMatchObject({
      paidRevenue: 23000,
      paidOrders: 4,
      cancelledOrRefunded: 2,
    });
    expect(res.body.byStatus.map((s: { statusId: number }) => s.statusId)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);
    expect(res.body.recentOrders.total).toBe(8);
  });

  it('status restringe o conjunto, mas o cartão de canceladas continua', async () => {
    const delivered = await overview({ status: '5' });
    expect(delivered.body.cards).toMatchObject({
      paidRevenue: 10000,
      paidOrders: 1,
      awaitingPayment: 0,
      toShip: 0,
      cancelledOrRefunded: 2,
    });
    expect(delivered.body.byStatus).toEqual([{ statusId: 5, count: 1 }]);
    expect(ids(delivered.body)).toEqual(idsOf('entreguePix'));

    const cancelled = await overview({ status: '6' });
    expect(cancelled.body.cards).toMatchObject({ paidRevenue: 0, averageTicket: 0 });
    expect(cancelled.body.topProducts).toEqual([]);
    expect(ids(cancelled.body)).toEqual(idsOf('canceladoPix'));
  });

  it.each([
    ['pix', 10000, 1, ['entreguePix']],
    ['boleto', 5000, 0, ['pagoBoleto']],
    ['cartao', 6000, 1, ['separandoCartao', 'pendenteCartao']],
  ])('payment=%s filtra cartões e lista', async (payment, revenue, cancelled, keys) => {
    const res = await overview({ payment });
    expect(res.body.cards).toMatchObject({
      paidRevenue: revenue,
      cancelledOrRefunded: cancelled,
    });
    expect(ids(res.body)).toEqual(idsOf(...keys));
  });

  it('search vale só para a lista: número do pedido, nome ou e-mail', async () => {
    const byId = await overview({ search: orders.entreguePix.id.slice(0, 8).toUpperCase() });
    expect(ids(byId.body)).toEqual(idsOf('entreguePix'));
    expect(byId.body.cards.paidRevenue).toBe(23000);

    const byName = await overview({ search: 'beatriz' });
    expect(ids(byName.body)).toEqual(idsOf('pagoBoleto', 'enviadoOutro'));

    const byEmail = await overview({ search: 'bia.painel@' });
    expect(ids(byEmail.body)).toEqual(idsOf('pagoBoleto', 'enviadoOutro'));

    // Curinga do LIKE é tratado como texto
    const wildcard = await overview({ search: '%' });
    expect(wildcard.body.recentOrders.total).toBe(0);
  });

  it('pagina a lista de pedidos e limita a 50 por página', async () => {
    const second = await overview({ page: '2', limit: '2' });
    expect(ids(second.body)).toEqual(idsOf('pendenteCartao', 'pagoBoleto'));
    expect(second.body.recentOrders).toMatchObject({ total: 6, page: 2, limit: 2 });

    const huge = await overview({ limit: '500' });
    expect(huge.body.recentOrders.limit).toBe(50);
  });

  it.each([
    [{ from: '2026-02-30' }],
    [{ to: '14/03/2026' }],
    [{ from: '2026-03-12', to: '2026-03-11' }],
    [{ from: '0001-01-01' }],
    [{ status: '9' }],
    [{ payment: 'dinheiro' }],
    [{ includeCancelled: 'sim' }],
    [{ page: '0' }],
  ])('responde 400 para parâmetro inválido %j', async (query) => {
    const res = await overview(query as Record<string, string>);
    expect(res.status).toBe(400);
  });

  it('exige login de admin', async () => {
    expect((await overview({}, null)).status).toBe(401);
    expect((await overview({}, customer)).status).toBe(403);
  });
});
