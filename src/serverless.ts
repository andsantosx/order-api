import 'reflect-metadata';
import { IncomingMessage, ServerResponse } from 'http';
import { waitUntil } from '@vercel/functions';
import app from './app';
import { AppDataSource } from './data-source';
import { EmailHandler } from './api/subscribers/EmailHandler';
import { AnalyticsHandler } from './api/subscribers/AnalyticsHandler';
import { flushBackgroundTasks } from './utils/backgroundTasks';
import { log } from './config/logger';

/**
 * Entrada serverless (Vercel). O modo servidor continua em server.ts.
 * Sem Socket.io (não há WebSocket nem processo contínuo) e sem node-cron
 * (as rotinas são disparadas por POST /api/internal/jobs/:job).
 */

// Uma vez por instância: registrar de novo duplicaria os e-mails
EmailHandler.init();
AnalyticsHandler.init();

let database: Promise<unknown> | undefined;

// Uma única conexão compartilhada entre invocações; se falhar, a próxima tenta de novo
function connectDatabase(): Promise<unknown> {
  database ??= AppDataSource.initialize().catch((error: unknown) => {
    database = undefined;
    throw error;
  });
  return database;
}

// Resolve quando a aplicação termina de responder, mesmo que o cliente já tenha desconectado
function whenResponseEnds(res: ServerResponse): Promise<void> {
  return new Promise((resolve) => {
    res.once('finish', () => resolve());
    res.once('close', () => {
      if (res.writableEnded) return resolve();

      const end = res.end;
      res.end = function (this: ServerResponse, ...args: unknown[]) {
        resolve();
        return Reflect.apply(end, this, args);
      } as ServerResponse['end'];
    });
  });
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // A função congela depois da resposta: waitUntil a mantém viva até e-mails e afins terminarem
  waitUntil(whenResponseEnds(res).then(flushBackgroundTasks));

  try {
    await connectDatabase();
  } catch (error: unknown) {
    log.error('Erro ao conectar ao banco de dados', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ status: 'error', message: 'Serviço indisponível' }));
    return;
  }

  app(req, res);
}
