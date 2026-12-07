import { Order } from '../entities/Order';
import { ShippingAddress } from '../entities/ShippingAddress';
import {
  PaymentRequestBody,
  PaymentRequestData,
  MercadoPagoItem,
  MercadoPagoPaymentResponse,
  PayerData,
} from '../../types/payment';
import { MONEY } from '../../constants';

export class PaymentMapper {
  /**
   * Converte um Pedido e dados do Pagamento para o corpo da requisição do Mercado Pago
   * Foca em enviar o máximo de detalhes possível para atingir score de segurança 100/100
   *
   * `useOrderAddress` é verdadeiro só para o dono do pedido e o admin. Para os demais vale
   * apenas o endereço digitado, completo; sem ele o envio segue sem endereço.
   */
  public static toMercadoPago(
    order: Order,
    data: PaymentRequestData,
    useOrderAddress: boolean,
  ): PaymentRequestBody {
    const amount = Number(order.totalAmount) / MONEY.CENTS_PER_REAL;

    // Mapeamento detalhado do Payer (Anti-fraude 100/100)
    const payerName = order.user?.name || order.guestEmail || 'Cliente Final';
    const payer = (data.payer || {
      email: order.user?.email || order.guestEmail || 'convidado@checkout.com',
      firstName: (payerName.split(' ')[0] || 'Cliente').trim(),
      lastName: (payerName.split(' ').slice(1).join(' ') || 'Final').trim(),
    }) as PayerData;

    const address = useOrderAddress
      ? this.fromOrderAddress(order.shippingAddress?.[0])
      : this.fromTypedAddress(data.payer?.address);

    const mpBody: PaymentRequestBody = {
      transaction_amount: amount,
      description: `Pedido #${order.id.toString().slice(-6)} - Ordersc`,
      payment_method_id: data.paymentMethodId || data.formData?.payment_method_id || 'pix',
      external_reference: order.id.toString(),
      notification_url: data.notificationUrl || process.env.MERCADOPAGO_WEBHOOK_URL,
      statement_descriptor: 'ORDERSC PAY',

      payer: {
        email: payer.email,
        first_name: payer.firstName,
        last_name: payer.lastName,
        identification: {
          type: payer.identification?.type || 'CPF',
          number: payer.identification?.number?.replace(/\D/g, '') || '',
        },
        address,
      },

      additional_info: {
        items: this.mapItems(order),
        payer: {
          first_name: payer.firstName,
          last_name: payer.lastName,
          registration_date: order.user?.createdAt?.toISOString() || new Date().toISOString(),
          phone: payer.phone
            ? {
                area_code: payer.phone.areaCode || '11',
                number: payer.phone.number || '',
              }
            : undefined,
          address: address && {
            zip_code: address.zip_code,
            street_name: address.street_name,
            street_number: address.street_number,
          },
        },
      },

      metadata: {
        order_id: order.id.toString(),
        device_id: data.deviceId || data.formData?.device_id || '',
      },

      installments:
        data.paymentMethodId === 'pix' || data.paymentMethodId?.includes('ticket')
          ? 1
          : data.installments || 1,
      token: data.token || data.formData?.token,
      issuer_id: Number(data.issuerId || data.formData?.issuer_id) || undefined,
    };

    return mpBody;
  }

  private static fromOrderAddress(shipping?: ShippingAddress) {
    return {
      zip_code: shipping?.zipCode?.replace(/\D/g, '') || '00000000',
      street_name: shipping?.street || 'Rua não informada',
      street_number: (shipping?.number || '0').toString(),
      neighborhood: shipping?.neighborhood || 'Centro',
      city: shipping?.city || 'Cidade não informada',
      federal_unit: (shipping?.state || 'SP').substring(0, 2).toUpperCase(),
    };
  }

  /** Endereço digitado por quem paga, ou nada se faltar algum campo */
  private static fromTypedAddress(typed?: PayerData['address']) {
    const address = {
      zip_code: typed?.zipCode?.replace(/\D/g, '') ?? '',
      street_name: typed?.streetName?.trim() ?? '',
      street_number: String(typed?.streetNumber ?? '').trim(),
      neighborhood: typed?.neighborhood?.trim() ?? '',
      city: typed?.cityName?.trim() ?? '',
      federal_unit: (typed?.federalUnit || typed?.stateId || '').trim().toUpperCase(),
    };
    const isComplete =
      Object.values(address).every(Boolean) &&
      address.zip_code.length === 8 &&
      address.federal_unit.length === 2;

    return isComplete ? address : undefined;
  }

  /**
   * Mapeia os itens do pedido para o formato detalhado do Mercado Pago
   */
  private static mapItems(order: Order): MercadoPagoItem[] {
    return (order.items || []).map((item) => ({
      id: item.product?.id || 'unknown',
      title: item.product?.name || 'Produto',
      description: item.product?.name || 'Item do pedido',
      category_id: 'others',
      quantity: item.quantity,
      unit_price: Number(item.unitPrice) / MONEY.CENTS_PER_REAL,
    }));
  }

  /**
   * Resposta para o frontend: lista fixa de campos, só os que o site usa.
   * A resposta do Mercado Pago ecoa pagador e endereço, então nada é repassado em bloco.
   */
  public static toFrontendResponse(result: MercadoPagoPaymentResponse) {
    // Force conversion to a plain object because the SDK might return a class instance
    // that doesn't serialize properly over the wire.
    const raw = JSON.parse(JSON.stringify(result));

    // Robustly find point_of_interaction
    const interaction = raw.point_of_interaction || raw.pointOfInteraction || {};
    const data = {
      ...(raw.transaction_details || raw.transactionDetails),
      ...(interaction.transaction_data || interaction.transactionData),
    };

    return {
      id: raw.id,
      status: raw.status,
      statusDetail: raw.status_detail || raw.statusDetail,
      paymentMethodId: raw.payment_method_id || raw.paymentMethodId,
      dateOfExpiration: raw.date_of_expiration || raw.dateOfExpiration || data.expires_at,
      qrCode: data.qr_code,
      qrCodeBase64: data.qr_code_base64,
      barcode:
        data.digitable_line ||
        raw.barcode?.content ||
        data.barcode?.content ||
        data.bar_code ||
        (typeof data.barcode === 'string' ? data.barcode : undefined),
      ticketUrl: data.external_resource_url || data.ticket_url,
    };
  }
}
