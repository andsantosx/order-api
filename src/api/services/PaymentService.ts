import { AppError } from '../middlewares/errorHandler';
import { HTTP_STATUS, PAYMENT_STATUS_LABELS } from '../../constants';
import { log } from '../../config/logger';
import { MercadoPagoPaymentResponse, PaymentRequestData, WebhookBody } from '../../types/payment';
import {
  MercadoPagoPaymentStatus,
  MercadoPagoStatusDetail,
  OrderDomainEvent,
  ChangedByRole,
} from '../../types/domain-enums';
import { OrderService } from './OrderService';
import { Order, OrderStatus, ORDER_STATUS_EVENTS } from '../entities/Order';
import { PaymentMapper } from '../mappers/PaymentMapper';
import {
  PaymentException,
  PaymentProcessingException,
  PaymentRejectedException,
  PaymentValidationException,
} from '../exceptions/PaymentException';
import { AppDataSource } from '../../data-source';
import { client } from '../../config/mercadopago';
import { Payment, PaymentRefund } from 'mercadopago';
import { domainEvents } from '../domain/events/DomainEvents';
import { trackBackgroundTask } from '../../utils/backgroundTasks';
import { OrderHistoryService } from './OrderHistoryService';
import { injectable, container } from 'tsyringe';
import { JwtPayload } from '../../types';

/** Boleto e lotérica: o Mercado Pago pede o endereço do pagador */
const BOLETO_METHODS = /^(bol|pec)|ticket/;

/** E-mail e números longos (CPF, telefone, CEP) que uma mensagem de erro possa repetir */
const PERSONAL_DATA = /\S+@\S+|\d[\d.-]{6,}\d/g;

const paymentClient = new Payment(client);
const refundClient = new PaymentRefund(client);

/**
 * Mapeamento tipado: status do Mercado Pago → status interno do pedido.
 *
 * Regras de negócio:
 * - approved    → PAID (pagamento confirmado)
 * - pending     → PROCESSING (aguardando confirmação, ex: PIX gerado)
 * - in_process  → PROCESSING (em análise de risco/antifraude)
 * - authorized  → PROCESSING (pré-autorizado, ainda não capturado)
 * - rejected    → CANCELLED (recusado, sem retenção de valores)
 * - cancelled   → CANCELLED (cancelado antes da liquidação)
 * - refunded    → REFUNDED (reembolso confirmado)
 * - charged_back → REFUNDED (chargeback — reembolso forçado pelo banco)
 */
const MP_TO_ORDER_STATUS: Record<MercadoPagoPaymentStatus, OrderStatus> = {
  [MercadoPagoPaymentStatus.APPROVED]: OrderStatus.PAID,
  [MercadoPagoPaymentStatus.PENDING]: OrderStatus.PROCESSING,
  [MercadoPagoPaymentStatus.AUTHORIZED]: OrderStatus.PROCESSING,
  [MercadoPagoPaymentStatus.IN_PROCESS]: OrderStatus.PROCESSING,
  [MercadoPagoPaymentStatus.IN_MEDIATION]: OrderStatus.PROCESSING,
  [MercadoPagoPaymentStatus.REJECTED]: OrderStatus.PENDING,
  [MercadoPagoPaymentStatus.CANCELLED]: OrderStatus.CANCELLED,
  [MercadoPagoPaymentStatus.REFUNDED]: OrderStatus.REFUNDED,
  [MercadoPagoPaymentStatus.CHARGED_BACK]: OrderStatus.REFUNDED,
};

/**
 * Mensagens amigáveis por status_detail do Mercado Pago.
 * Exibidas diretamente ao usuário em caso de rejeição.
 */
const STATUS_DETAIL_MESSAGES: Partial<Record<MercadoPagoStatusDetail, string>> = {
  [MercadoPagoStatusDetail.ACCREDITED]: 'Pagamento aprovado e creditado com sucesso.',
  [MercadoPagoStatusDetail.PENDING_CONTINGENCY]: 'Pagamento em análise, aguarde a confirmação.',
  [MercadoPagoStatusDetail.PENDING_REVIEW_MANUAL]: 'Pagamento em análise manual pelo sistema.',
  [MercadoPagoStatusDetail.PENDING_WAITING_TRANSFER]: 'Aguardando transferência via PIX.',
  [MercadoPagoStatusDetail.PENDING_WAITING_PAYMENT]:
    'Aguardando conclusão do pagamento pelo usuário.',
  [MercadoPagoStatusDetail.CC_REJECTED_INSUFFICIENT_AMOUNT]: 'Saldo insuficiente no cartão.',
  [MercadoPagoStatusDetail.CC_REJECTED_HIGH_RISK]: 'Transação recusada por segurança.',
  [MercadoPagoStatusDetail.CC_REJECTED_BAD_FILLED_CARD_NUMBER]: 'Número de cartão inválido.',
  [MercadoPagoStatusDetail.CC_REJECTED_BAD_FILLED_DATE]: 'Data de validade inválida.',
  [MercadoPagoStatusDetail.CC_REJECTED_BAD_FILLED_SECURITY_CODE]: 'Código de segurança inválido.',
  [MercadoPagoStatusDetail.CC_REJECTED_BLACKLIST]: 'Cartão não autorizado.',
  [MercadoPagoStatusDetail.CC_REJECTED_CALL_FOR_AUTHORIZE]:
    'Ligue para o banco para autorizar a transação.',
  [MercadoPagoStatusDetail.BY_MERCHANT]: 'Pagamento cancelado pelo lojista.',
  [MercadoPagoStatusDetail.REFUNDED]: 'O valor do pagamento foi estornado.',
  [MercadoPagoStatusDetail.CHARGED_BACK]: 'Pagamento contestado (chargeback).',
};

@injectable()
export class PaymentService {
  private orderService: OrderService;
  private orderRepository = AppDataSource.getRepository(Order);

  constructor() {
    this.orderService = container.resolve(OrderService);
  }

  /**
   * Processa o pagamento via Mercado Pago (Checkout Transparente).
   *
   * Fluxo:
   * 1. Busca o pedido e confere se ainda pode ser pago
   * 2. Constrói o payload para o MP
   * 3. Envia o pagamento
   * 4. Sincroniza o status do pedido
   * 5. Retorna resposta normalizada para o frontend
   */
  public async processPayment(data: PaymentRequestData, viewer?: JwtPayload): Promise<unknown> {
    const orderId = data.orderId || data.externalReference || data.metadata?.orderId;

    if (!orderId) {
      throw new PaymentProcessingException(
        'Identificador do pedido (orderId) ausente na requisição',
      );
    }

    try {
      const order = await this.orderService.getOne(orderId as string, undefined, true);

      if (!order.isPayable()) {
        throw new AppError(
          'Este pedido não pode mais ser pago.',
          HTTP_STATUS.CONFLICT,
          true,
          'ORDER_NOT_PAYABLE',
        );
      }

      // O endereço do pedido não vai no pagamento de quem não é o dono nem admin
      const isOwner = this.orderService.canSeeEverything(order, viewer?.userId, viewer?.isAdmin);
      const mpBody = PaymentMapper.toMercadoPago(order, data, isOwner);

      if (BOLETO_METHODS.test(mpBody.payment_method_id) && !mpBody.payer.address) {
        throw new AppError(
          'Informe o endereço completo do pagador para gerar o boleto.',
          HTTP_STATUS.BAD_REQUEST,
          true,
          'PAYER_ADDRESS_REQUIRED',
        );
      }

      // Validação crítica para Boletos: CPF é obrigatório pela API do MP
      if (mpBody.payment_method_id.includes('ticket') && !mpBody.payer?.identification?.number) {
        throw new PaymentValidationException(
          'O CPF é obrigatório para pagamentos via Boleto. Por favor, preencha seus dados corretamente.',
        );
      }

      const idempotencyKey = `order_${order.id}_${Date.now()}`;

      // O corpo leva CPF, e-mail, endereço e token do cartão: nunca vai para o log
      log.info('[PaymentService] Sending to Mercado Pago', {
        orderId: order.id,
        method: mpBody.payment_method_id,
        amount: mpBody.transaction_amount,
      });

      const response = await paymentClient.create({
        body: mpBody,
        requestOptions: { idempotencyKey },
      });

      const result = response as unknown as MercadoPagoPaymentResponse;

      log.info('[PaymentService] MP response received', {
        orderId: order.id,
        paymentId: result.id,
        status: result.status,
        statusDetail: result.status_detail,
      });

      await this.syncOrderWithPaymentResult(order, result);

      return PaymentMapper.toFrontendResponse(result);
    } catch (error: unknown) {
      if (error instanceof AppError || error instanceof PaymentException) {
        throw error;
      }
      this.handlePaymentError(error, orderId as string);
    }
  }

  /**
   * Sincroniza o status do pedido com o resultado do Mercado Pago.
   * Respeita a máquina de estados, registra histórico e dispara eventos de domínio.
   */
  private async syncOrderWithPaymentResult(
    order: Order,
    result: MercadoPagoPaymentResponse,
  ): Promise<void> {
    const mpStatus = result.status as MercadoPagoPaymentStatus;
    const newStatus = MP_TO_ORDER_STATUS[mpStatus] ?? OrderStatus.PROCESSING;

    // Máquina de estados: não regredir status já confirmado
    if (!order.canTransitionTo(newStatus)) {
      log.warn('[PaymentService] Transition blocked by state machine', {
        orderId: order.id,
        currentStatus: order.statusId,
        attemptedStatus: newStatus,
        mpStatus,
      });
      return;
    }

    const previousStatusId = order.statusId;

    const updatePayload: Partial<Order> = {
      statusId: newStatus,
      paymentId: result.id?.toString(),
      paymentMethod: result.payment_method_id,
      installments: result.installments || 1,
      cardLastFour: result.card?.last_four_digits,
    };

    if (newStatus === OrderStatus.CANCELLED) {
      updatePayload.cancelledAt = new Date();
    }

    await this.orderRepository.update(order.id, updatePayload);

    // Registrar no histórico (fire-and-forget)
    const mpStatusLabel = PAYMENT_STATUS_LABELS[result.status] || result.status;
    const mpDetailLabel =
      STATUS_DETAIL_MESSAGES[result.status_detail as MercadoPagoStatusDetail] ||
      result.status_detail;

    trackBackgroundTask(
      OrderHistoryService.record({
        order: { ...order, statusId: previousStatusId } as Order,
        toStatusId: newStatus,
        changedByRole: ChangedByRole.PAYMENT_GATEWAY,
        notes: `Sistema: ${mpStatusLabel}${mpDetailLabel ? ` - ${mpDetailLabel}` : ''}`,
      }),
    );

    // Disparar evento de domínio correspondente
    const domainEvent = ORDER_STATUS_EVENTS[newStatus];
    if (domainEvent) {
      domainEvents.dispatch(domainEvent, {
        orderId: order.id,
        userId: order.user?.id,
        newStatusId: newStatus,
        previousStatusId,
        mpStatus: result.status,
        mpStatusDetail: result.status_detail,
        paymentMethod: result.payment_method_id,
        notes: `Sistema: ${mpStatusLabel}${mpDetailLabel ? ` - ${mpDetailLabel}` : ''}`,
      });
    }

    // Pagamento rejeitado: dispara evento extra com motivo amigável para o usuário
    if (mpStatus === MercadoPagoPaymentStatus.REJECTED) {
      domainEvents.dispatch(OrderDomainEvent.PAYMENT_REJECTED, {
        orderId: order.id,
        userId: order.user?.id,
        statusDetail: result.status_detail,
        friendlyReason: this.getFriendlyMessage(result.status_detail as MercadoPagoStatusDetail),
      });
    }

    log.info('[PaymentService] Order status synced', {
      orderId: order.id,
      from: previousStatusId,
      to: newStatus,
      mpStatus,
    });
  }

  /**
   * Reembolsa um pedido pago (somente admin).
   */
  public async refundPayment(orderId: string): Promise<unknown> {
    const order = await this.orderService.getOne(orderId, undefined, true);

    if (!order?.paymentId) {
      throw new PaymentProcessingException('Pedido não encontrado ou sem ID de pagamento');
    }

    if (!order.canTransitionTo(OrderStatus.REFUNDED)) {
      throw new AppError(
        `Não é possível reembolsar um pedido no status "${order.status?.label ?? order.statusId}".`,
        HTTP_STATUS.BAD_REQUEST,
      );
    }

    try {
      const refund = await refundClient.create({ payment_id: Number(order.paymentId) });
      const previousStatusId = order.statusId;

      await this.orderRepository.update(order.id, { statusId: OrderStatus.REFUNDED });

      trackBackgroundTask(
        OrderHistoryService.record({
          order: { ...order, statusId: previousStatusId } as Order,
          toStatusId: OrderStatus.REFUNDED,
          changedByRole: ChangedByRole.SYSTEM,
          notes: 'Reembolso processado via sistema',
        }),
      );

      domainEvents.dispatch(OrderDomainEvent.ORDER_REFUNDED, {
        orderId: order.id,
        userId: order.user?.id,
        newStatusId: OrderStatus.REFUNDED,
        previousStatusId,
        notes: 'Reembolso processado via Mercado Pago',
      });

      return refund;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new PaymentProcessingException(`Erro no estorno: ${message}`);
    }
  }

  /**
   * Cancela um pedido.
   *
   * Regras:
   * - Usuário: pode cancelar apenas pedidos com status PENDING
   * - Admin: pode cancelar qualquer estado permitido pela máquina de estados
   * - Ambos: verificação canTransitionTo() garante transições seguras
   */
  public async cancelOrder(orderId: string, userId: string, isAdmin: boolean): Promise<Order> {
    const order = await this.orderService.getOne(orderId, userId, isAdmin);

    // Idempotência: pedido já cancelado
    if (order.statusId === OrderStatus.CANCELLED) {
      return order;
    }

    // Máquina de estados
    if (!order.canTransitionTo(OrderStatus.CANCELLED)) {
      throw new AppError(
        isAdmin
          ? `Não é possível cancelar um pedido com status "${order.status?.label ?? order.statusId}".`
          : 'Apenas pedidos pendentes podem ser cancelados pelo cliente.',
        HTTP_STATUS.BAD_REQUEST,
      );
    }

    // Regra rigorosa: só pode cancelar se for PENDING (1) ou PROCESSING (2)
    const canCancel =
      order.statusId === OrderStatus.PENDING || order.statusId === OrderStatus.PROCESSING;

    if (!canCancel) {
      throw new AppError(
        `Não é possível cancelar um pedido com status "${order.status?.label ?? order.statusId}". Pedidos pagos ou em trânsito não permitem cancelamento direto.`,
        HTTP_STATUS.BAD_REQUEST,
      );
    }

    const previousStatusId = order.statusId;

    await this.orderRepository.update(order.id, {
      statusId: OrderStatus.CANCELLED,
      cancelledAt: new Date(),
    });

    trackBackgroundTask(
      OrderHistoryService.record({
        order: { ...order, statusId: previousStatusId } as Order,
        toStatusId: OrderStatus.CANCELLED,
        changedById: userId,
        changedByRole: isAdmin ? ChangedByRole.ADMIN : ChangedByRole.USER,
        notes: isAdmin ? 'Cancelado pelo administrador' : 'Cancelado pelo cliente',
      }),
    );

    domainEvents.dispatch(OrderDomainEvent.ORDER_CANCELLED, {
      orderId: order.id,
      userId: order.user?.id,
      cancelledById: userId,
      newStatusId: OrderStatus.CANCELLED,
      previousStatusId,
      notes: isAdmin ? 'Cancelado pelo administrador' : 'Cancelado pelo cliente',
    });

    order.statusId = OrderStatus.CANCELLED;
    return order;
  }

  /**
   * Consulta o status de um pagamento diretamente no Mercado Pago.
   */
  public async getPayment(paymentId: number): Promise<MercadoPagoPaymentResponse> {
    try {
      const response = await paymentClient.get({ id: paymentId });
      return response as unknown as MercadoPagoPaymentResponse;
    } catch {
      throw new AppError('Pagamento não encontrado', HTTP_STATUS.NOT_FOUND);
    }
  }

  /**
   * Processa notificações IPN/Webhook do Mercado Pago.
   * Garante sincronização assíncrona e automática do status do pedido.
   */
  public async handleWebhook(payload: WebhookBody): Promise<{ received: boolean }> {
    const { type, data } = payload;

    if (type === 'payment' && data?.id) {
      try {
        log.info('[Webhook] MP notification received', { paymentId: data.id, type });

        const payment = await paymentClient.get({ id: data.id });
        const result = payment as unknown as MercadoPagoPaymentResponse;
        const orderId = result.metadata?.order_id ?? result.external_reference;

        if (orderId) {
          const order = await this.orderRepository.findOne({
            where: { id: orderId as string },
            relations: ['user', 'status'],
          });

          if (order) {
            await this.syncOrderWithPaymentResult(order, result);
            log.info('[Webhook] Order synchronized', { orderId, mpStatus: result.status });
          } else {
            log.warn('[Webhook] Order not found for payment', { orderId, paymentId: data.id });
          }
        }
      } catch (error: unknown) {
        log.error('[Webhook] Error processing notification', {
          error: error instanceof Error ? error.message : 'Unknown error',
          paymentId: data.id,
        });
      }
    }

    return { received: true };
  }

  private handlePaymentError(error: unknown, orderId: string): never {
    const err = error as {
      statusCode?: number;
      status?: number;
      message?: string;
      status_detail?: string;
    };
    const statusCode = err.statusCode ?? err.status ?? 500;
    const message = err.message ?? 'Erro inesperado no checkout';

    // Mensagem e descrições do MP podem repetir dados do pagador; os códigos bastam
    const { cause } = error as { cause?: unknown };

    log.error('[PaymentService] Payment failure', {
      orderId,
      statusCode,
      errorCodes: Array.isArray(cause) ? cause.map((item) => item?.code) : [],
      // O Mercado Pago rejeita com objeto simples; Error é falha de rede, lib ou código
      ...(error instanceof Error && {
        errorName: error.name,
        errorMessage: error.message.replace(PERSONAL_DATA, '[oculto]'),
      }),
    });

    if (err.status_detail) {
      throw new PaymentRejectedException(
        this.getFriendlyMessage(err.status_detail as MercadoPagoStatusDetail),
        err.status_detail,
      );
    }

    // Capture specific API error messages like "remove_installment"
    // and convert to 400 Validation Error instead of 500
    const isInstallmentError = message.toLowerCase().includes('installment');

    if (isInstallmentError || statusCode === 400) {
      throw new PaymentValidationException(
        isInstallmentError
          ? 'O número de parcelas selecionado não é permitido para este cartão.'
          : message,
        isInstallmentError ? 'remove_installment' : undefined,
      );
    }

    throw new PaymentProcessingException(message);
  }

  private getFriendlyMessage(statusDetail: MercadoPagoStatusDetail): string {
    return (
      STATUS_DETAIL_MESSAGES[statusDetail] ??
      'Pagamento recusado. Tente novamente ou use outro método.'
    );
  }
}
