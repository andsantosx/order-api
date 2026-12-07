import { Request, Response, NextFunction } from 'express';
import { env } from '../../config/env';
import { HTTP_STATUS } from '../../constants';
import { secureCompare } from '../../utils/secureCompare';

/**
 * Autentica as chamadas do agendador externo por "Authorization: Bearer <CRON_SECRET>".
 */
export const cronSecretMiddleware = (req: Request, res: Response, next: NextFunction) => {
  if (!env.CRON_SECRET) {
    return res.status(503).json({ status: 'error', message: 'Jobs HTTP não configurados' });
  }

  const [scheme, token] = (req.get('authorization') ?? '').split(' ');
  if (scheme !== 'Bearer' || !token || !secureCompare(token, env.CRON_SECRET)) {
    return res
      .status(HTTP_STATUS.UNAUTHORIZED)
      .json({ status: 'error', message: 'Não autorizado' });
  }

  next();
};
