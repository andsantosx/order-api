import { Request, Response, NextFunction } from 'express';
import { AuditService } from '../services/AuditService';
import { log } from '../../config/logger';
import { trackBackgroundTask } from '../../utils/backgroundTasks';

/**
 * Middleware de Auditoria Admin
 *
 * Intercepta as requisições de ADMIN e as envia ao AuditService para
 * persistência no banco de dados.
 *
 * Fornece rastreabilidade completa das ações do administrador.
 */
interface AuditOptions {
  /** O que gravar no lugar do corpo cru do pedido */
  payload?: (req: Request, res: Response) => Record<string, unknown>;
  /** Grava também a tentativa recusada (4xx) */
  includeClientErrors?: boolean;
}

export const auditMiddleware = (actionName?: string, options: AuditOptions = {}) => {
  return async (req: Request, res: Response, next: NextFunction) => {
    // Registramos após a execução da rota para capturar o payload final
    res.on('finish', () => {
      const isSuccess = res.statusCode >= 200 && res.statusCode < 300;
      const isClientError = res.statusCode >= 400 && res.statusCode < 500;
      if ((isSuccess || (isClientError && options.includeClientErrors)) && req.user) {
        const { user } = req;
        const finalAction = actionName || `ADMIN_ACTION_${req.method}_${req.path}`;

        trackBackgroundTask(
          AuditService.log({
            adminId: user.userId,
            adminEmail: user.email,
            action: finalAction,
            method: req.method,
            path: req.path,
            resourceId: req.params.id as string | undefined,
            payload: options.payload?.(req, res) ?? (req.body as Record<string, unknown>),
            ip: req.ip || 'unknown',
            userAgent: req.get('user-agent') || 'unknown',
          }).catch((err: unknown) => log.error('[AuditMiddleware] Failed to log', { err })),
        );
      }
    });

    next();
  };
};
