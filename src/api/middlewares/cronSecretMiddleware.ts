import { createHash, timingSafeEqual } from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { env } from '../../config/env';
import { HTTP_STATUS } from '../../constants';

// Digests têm sempre o mesmo tamanho: a comparação não revela nem o comprimento do segredo
const digest = (value: string) => createHash('sha256').update(value).digest();

/**
 * Autentica as chamadas do agendador externo por "Authorization: Bearer <CRON_SECRET>".
 */
export const cronSecretMiddleware = (req: Request, res: Response, next: NextFunction) => {
  if (!env.CRON_SECRET) {
    return res.status(503).json({ status: 'error', message: 'Jobs HTTP não configurados' });
  }

  const [scheme, token] = (req.get('authorization') ?? '').split(' ');
  if (scheme !== 'Bearer' || !token || !timingSafeEqual(digest(token), digest(env.CRON_SECRET))) {
    return res
      .status(HTTP_STATUS.UNAUTHORIZED)
      .json({ status: 'error', message: 'Não autorizado' });
  }

  next();
};
