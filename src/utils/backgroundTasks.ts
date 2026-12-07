import { log } from '../config/logger';

/**
 * Registro do trabalho que continua depois da resposta HTTP (e-mails, analytics, auditoria).
 * Numa função serverless o processo congela ao responder, então o wrapper precisa esperar
 * por estas promises. No modo servidor o registro não muda o comportamento.
 */
const pending = new Set<Promise<void>>();

export function trackBackgroundTask(task: Promise<unknown>): void {
  const tracked: Promise<void> = task
    .then(
      () => undefined,
      (error: unknown) => {
        log.error('Falha em tarefa de segundo plano', {
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      },
    )
    .finally(() => pending.delete(tracked));

  pending.add(tracked);
}

export async function flushBackgroundTasks(): Promise<void> {
  while (pending.size > 0) {
    await Promise.all(pending);
  }
}
