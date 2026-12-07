import { EventEmitter } from 'events';
import { log } from '../../../config/logger';
import { trackBackgroundTask } from '../../../utils/backgroundTasks';

/**
 * DomainEvents
 *
 * Implementação do padrão Mediator para desacoplar a lógica de negócio (Services)
 * de mecanismos de entrega ou infraestrutura (WebSockets, E-mails, Logs).
 *
 * Segue os princípios de Clean Architecture ao permitir que o domínio notifique
 * mudanças sem conhecer quem está ouvindo.
 */
class DomainEvents extends EventEmitter {
  private static instance: DomainEvents;

  private constructor() {
    super();
    this.setMaxListeners(20);
  }

  public static getInstance(): DomainEvents {
    if (!DomainEvents.instance) {
      DomainEvents.instance = new DomainEvents();
    }
    return DomainEvents.instance;
  }

  /**
   * Dispara um evento de domínio de forma segura
   */
  public dispatch(event: string, data: unknown): void {
    log.debug(`[DomainEvent] Dispatching: ${event}`);
    // Equivale a emit(), guardando as promises dos handlers assíncronos
    for (const listener of this.rawListeners(event)) {
      const result: unknown = listener.call(this, data);
      if (result instanceof Promise) trackBackgroundTask(result);
    }
  }

  /**
   * Registra um listener para um evento
   */
  public subscribe(event: string, handler: (data: unknown) => void): void {
    log.debug(`[DomainEvent] Subscribed to: ${event}`);
    this.on(event, handler);
  }
}

export const domainEvents = DomainEvents.getInstance();
