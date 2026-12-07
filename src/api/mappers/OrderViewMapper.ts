import { Order } from '../entities/Order';
import { OrderStatusHistory } from '../entities/OrderStatusHistory';
import { ChangedByRole } from '../../types/domain-enums';

/**
 * Visão restrita do pedido, para quem não provou ser o dono nem é admin.
 *
 * Leva só o necessário para acompanhar e pagar. É montada campo a campo: coluna ou relação
 * nova no pedido não aparece aqui até ser incluída de propósito.
 */
export class OrderViewMapper {
  public static toRestricted(order: Order) {
    const { status, coupon } = order;

    return {
      restricted: true,
      id: order.id,
      statusId: order.statusId,
      status: status && { id: status.id, name: status.name, label: status.label },
      createdAt: order.createdAt,
      shippedAt: order.shippedAt,
      deliveredAt: order.deliveredAt,
      cancelledAt: order.cancelledAt,
      currency: order.currency,
      totalAmount: order.totalAmount,
      discountAmount: order.discountAmount,
      couponCode: order.couponCode,
      coupon: coupon && { code: coupon.code, discountPercentage: coupon.discountPercentage },
      paymentId: order.toJSON().paymentId, // já mascarado
      paymentMethod: order.paymentMethod,
      installments: order.installments,
      cardLastFour: order.cardLastFour,
      trackingCode: order.trackingCode,
      trackingUrl: order.trackingUrl,
      items: (order.items ?? []).map(({ id, quantity, size, unitPrice, totalPrice, product }) => ({
        id,
        quantity,
        size,
        unitPrice,
        totalPrice,
        product: product && {
          id: product.id,
          name: product.name,
          images: (product.images ?? []).map(({ url, position }) => ({ url, position })),
        },
      })),
      statusHistory: this.toRestrictedHistory(order.statusHistory ?? []),
    };
  }

  public static toRestrictedHistory(history: OrderStatusHistory[]) {
    return history.map((entry) => ({
      id: entry.id,
      fromStatusId: entry.fromStatusId,
      toStatusId: entry.toStatusId,
      createdAt: entry.createdAt,
      changedByRole: entry.changedByRole,
      // A nota do gateway é o motivo da recusa; as demais podem citar pessoas
      ...(entry.changedByRole === ChangedByRole.PAYMENT_GATEWAY && { notes: entry.notes }),
    }));
  }
}
