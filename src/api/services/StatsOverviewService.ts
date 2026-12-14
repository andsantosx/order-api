import { injectable } from 'tsyringe';
import { Brackets, ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import { AppDataSource } from '../../data-source';
import { Order, OrderStatus } from '../entities/Order';
import { OrderItem } from '../entities/OrderItem';
import { Product } from '../entities/Product';
import { PRODUCT_STATUS } from '../../constants';
import type { StatsOverviewQuery } from '../schemas/statsSchemas';

const TIMEZONE = 'America/Sao_Paulo';
const TOP_PRODUCTS = 10;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

const statusIn = (...statuses: OrderStatus[]) => `o.status_id IN (${statuses.join(', ')})`;

const PAID = statusIn(
  OrderStatus.PAID,
  OrderStatus.SHIPPED,
  OrderStatus.DELIVERED,
  OrderStatus.AWAITING_SHIPMENT,
);
const AWAITING_PAYMENT = statusIn(OrderStatus.PENDING, OrderStatus.PROCESSING);
const TO_SHIP = statusIn(OrderStatus.PAID, OrderStatus.AWAITING_SHIPMENT);
const CANCELLED = statusIn(OrderStatus.CANCELLED, OrderStatus.REFUNDED);

// orders.created_at não tem fuso: é o DEFAULT now() no fuso do banco (UTC no Supabase). O cast
// para timestamptz lê o valor nesse mesmo fuso, sem supor qual é.
const CREATED_AT = 'CAST(o.created_at AS timestamptz)';
const LOCAL_DAY = `to_char(${CREATED_AT} AT TIME ZONE '${TIMEZONE}', 'YYYY-MM-DD')`;

// payment_method guarda o id do Mercado Pago; boleto segue o mesmo padrão do PaymentService
const PAYMENT_METHOD = `CASE
  WHEN o.payment_method = 'pix' THEN 'pix'
  WHEN o.payment_method ~ '^(bol|pec)|ticket' THEN 'boleto'
  WHEN o.payment_method IN ('visa', 'master', 'amex', 'elo', 'hipercard', 'diners', 'cabal',
    'debvisa', 'debmaster', 'debelo', 'debcabal', 'maestro') THEN 'cartao'
  ELSE 'outro'
END`;

type Cards = Record<
  | 'paidRevenue'
  | 'paidOrders'
  | 'awaitingPayment'
  | 'toShip'
  | 'cancelledOrRefunded'
  | 'couponOrders'
  | 'discountTotal',
  string
> & { firstDay: string | null };

type Sales = { revenue: string; orders: string };

const toSales = ({ revenue, orders }: Sales) => ({
  revenue: Number(revenue),
  orders: Number(orders),
});

/**
 * Painel "Visão Geral": cartões, gráficos e lista de pedidos sobre o mesmo conjunto filtrado.
 *
 * Conjunto = período (dias de Brasília) + forma de pagamento + status. Sem status escolhido,
 * canceladas e reembolsadas ficam de fora. Valores em centavos.
 */
@injectable()
export class StatsOverviewService {
  private orderRepository = AppDataSource.getRepository(Order);
  private orderItemRepository = AppDataSource.getRepository(OrderItem);
  private productRepository = AppDataSource.getRepository(Product);

  async getOverview(filters: StatsOverviewQuery) {
    const [cards, byStatus, byPayment, days, topProducts, recentOrders, published, draft] =
      await Promise.all([
        this.getCards(filters),
        this.getByStatus(filters),
        this.getByPayment(filters),
        this.getSalesByDay(filters),
        this.getTopProducts(filters),
        this.getRecentOrders(filters),
        this.productRepository.countBy({ status: PRODUCT_STATUS.PUBLISHED }),
        this.productRepository.countBy({ status: PRODUCT_STATUS.DRAFT }),
      ]);

    const paidRevenue = Number(cards.paidRevenue);
    const paidOrders = Number(cards.paidOrders);

    return {
      period: { from: filters.from ?? null, to: filters.to ?? null, timezone: TIMEZONE },
      cards: {
        paidRevenue,
        paidOrders,
        averageTicket: paidOrders ? Math.round(paidRevenue / paidOrders) : 0,
        awaitingPayment: Number(cards.awaitingPayment),
        toShip: Number(cards.toShip),
        cancelledOrRefunded: Number(cards.cancelledOrRefunded),
        couponOrders: Number(cards.couponOrders),
        discountTotal: Number(cards.discountTotal),
        publishedProducts: published,
        draftProducts: draft,
      },
      salesByDay: this.fillDays(days, filters.from ?? cards.firstDay, filters.to),
      byStatus,
      byPayment,
      topProducts,
      recentOrders,
    };
  }

  /** Período e forma de pagamento. A consulta precisa ter `orders` com o apelido `o`. */
  private byPeriodAndPayment<T extends ObjectLiteral>(
    qb: SelectQueryBuilder<T>,
    { from, to, payment }: StatsOverviewQuery,
  ) {
    if (from) {
      qb.andWhere(`o.created_at >= CAST(:from AS timestamp) AT TIME ZONE '${TIMEZONE}'`, { from });
    }
    if (to) {
      qb.andWhere(
        `o.created_at < (CAST(:to AS timestamp) + INTERVAL '1 day') AT TIME ZONE '${TIMEZONE}'`,
        { to },
      );
    }
    if (payment) {
      qb.andWhere(`(${PAYMENT_METHOD}) = :payment`, { payment });
    }
    return qb;
  }

  private statusCondition({ status, includeCancelled }: StatsOverviewQuery) {
    if (status) return 'o.status_id = :status';
    return includeCancelled ? 'TRUE' : `NOT (${CANCELLED})`;
  }

  private orderSet<T extends ObjectLiteral>(
    qb: SelectQueryBuilder<T>,
    filters: StatsOverviewQuery,
  ) {
    return this.byPeriodAndPayment(qb, filters).andWhere(this.statusCondition(filters), {
      status: filters.status,
    });
  }

  private ordersInSet(filters: StatsOverviewQuery) {
    return this.orderSet(this.orderRepository.createQueryBuilder('o'), filters);
  }

  private async getCards(filters: StatsOverviewQuery): Promise<Cards> {
    const inSet = this.statusCondition(filters);
    const paid = `${inSet} AND ${PAID}`;

    // Sem o filtro de status no WHERE: o cartão de canceladas conta mesmo fora do conjunto
    const cards = await this.byPeriodAndPayment(
      this.orderRepository.createQueryBuilder('o'),
      filters,
    )
      .select(`COALESCE(SUM(o.total_amount) FILTER (WHERE ${paid}), 0)`, 'paidRevenue')
      .addSelect(`COUNT(*) FILTER (WHERE ${paid})`, 'paidOrders')
      .addSelect(`COUNT(*) FILTER (WHERE ${inSet} AND ${AWAITING_PAYMENT})`, 'awaitingPayment')
      .addSelect(`COUNT(*) FILTER (WHERE ${inSet} AND ${TO_SHIP})`, 'toShip')
      .addSelect(`COUNT(*) FILTER (WHERE ${CANCELLED})`, 'cancelledOrRefunded')
      .addSelect(`COUNT(*) FILTER (WHERE ${inSet} AND o.coupon_id IS NOT NULL)`, 'couponOrders')
      .addSelect(`COALESCE(SUM(o.discount_amount) FILTER (WHERE ${inSet}), 0)`, 'discountTotal')
      .addSelect(`MIN(${LOCAL_DAY}) FILTER (WHERE ${inSet})`, 'firstDay')
      .setParameter('status', filters.status)
      .getRawOne<Cards>();

    return cards!;
  }

  private async getByStatus(filters: StatsOverviewQuery) {
    const rows = await this.ordersInSet(filters)
      .select('o.status_id', 'statusId')
      .addSelect('COUNT(*)', 'count')
      .groupBy('o.status_id')
      .orderBy('o.status_id', 'ASC')
      .getRawMany<{ statusId: number; count: string }>();

    return rows.map(({ statusId, count }) => ({ statusId, count: Number(count) }));
  }

  private async getByPayment(filters: StatsOverviewQuery) {
    const rows = await this.ordersInSet(filters)
      .andWhere(PAID)
      .select(PAYMENT_METHOD, 'method')
      .addSelect('SUM(o.total_amount)', 'revenue')
      .addSelect('COUNT(*)', 'orders')
      .groupBy('method')
      .orderBy('revenue', 'DESC')
      .addOrderBy('method', 'ASC')
      .getRawMany<Sales & { method: string }>();

    return rows.map(({ method, ...sales }) => ({ method, ...toSales(sales) }));
  }

  /** Só os dias com venda; os zerados entram em `fillDays` */
  private getSalesByDay(filters: StatsOverviewQuery) {
    return this.ordersInSet(filters)
      .andWhere(PAID)
      .select(LOCAL_DAY, 'day')
      .addSelect('SUM(o.total_amount)', 'revenue')
      .addSelect('COUNT(*)', 'orders')
      .groupBy('day')
      .getRawMany<Sales & { day: string }>();
  }

  /** Todos os dias de `start` até `end` (padrão: hoje em Brasília) */
  private fillDays(rows: Array<Sales & { day: string }>, start: string | null, end?: string) {
    if (!start) return [];

    const today = new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE }).format(new Date());
    const last = Date.parse(end ?? today);
    const byDay = new Map(rows.map((row) => [row.day, toSales(row)]));
    const series = [];

    for (let time = Date.parse(start); time <= last; time += ONE_DAY_MS) {
      const date = new Date(time).toISOString().slice(0, 10);
      series.push({ date, ...(byDay.get(date) ?? { revenue: 0, orders: 0 }) });
    }
    return series;
  }

  private async getTopProducts(filters: StatsOverviewQuery) {
    // withDeleted: venda de produto excluído continua contando, com o nome do produto
    const qb = this.orderItemRepository
      .createQueryBuilder('item')
      .withDeleted()
      .innerJoin('item.order', 'o')
      .innerJoin('item.product', 'product');

    const rows = await this.orderSet(qb, filters)
      .andWhere(PAID)
      .select('product.id', 'productId')
      .addSelect('product.name', 'name')
      .addSelect('SUM(item.quantity)', 'units')
      .addSelect('SUM(item.total_price)', 'revenue')
      .groupBy('product.id')
      .addGroupBy('product.name')
      .orderBy('units', 'DESC')
      .addOrderBy('revenue', 'DESC')
      .addOrderBy('name', 'ASC')
      .limit(TOP_PRODUCTS)
      .getRawMany<{ productId: string; name: string; units: string; revenue: string }>();

    return rows.map(({ productId, name, units, revenue }) => ({
      productId,
      name,
      units: Number(units),
      revenue: Number(revenue),
    }));
  }

  /** A busca vale só para esta lista */
  private async getRecentOrders(filters: StatsOverviewQuery) {
    const { search, page, limit } = filters;
    const qb = this.ordersInSet(filters).leftJoin('o.user', 'customer');

    if (search) {
      const text = search.replace(/[\\%_]/g, '\\$&');
      qb.andWhere(
        new Brackets((where) => {
          where
            .where('CAST(o.id AS TEXT) ILIKE :prefix')
            .orWhere('customer.name ILIKE :contains')
            .orWhere('customer.email ILIKE :contains')
            .orWhere('o.guest_email ILIKE :contains');
        }),
        { prefix: `${text}%`, contains: `%${text}%` },
      );
    }

    const [total, rows] = await Promise.all([
      qb.getCount(),
      qb
        .clone()
        .select('o.id', 'id')
        .addSelect(`COALESCE(customer.name, '')`, 'customerName')
        .addSelect(CREATED_AT, 'createdAt')
        .addSelect('o.total_amount', 'totalAmount')
        .addSelect('o.status_id', 'statusId')
        .addSelect(PAYMENT_METHOD, 'paymentMethod')
        .orderBy('o.created_at', 'DESC')
        .addOrderBy('o.id', 'ASC')
        .offset((page - 1) * limit)
        .limit(limit)
        .getRawMany<{
          id: string;
          customerName: string;
          createdAt: Date;
          totalAmount: string;
          statusId: number;
          paymentMethod: string;
        }>(),
    ]);

    const data = rows.map((row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
      totalAmount: Number(row.totalAmount),
    }));

    return { data, total, page, limit };
  }
}
