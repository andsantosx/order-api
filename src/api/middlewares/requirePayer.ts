import { Request, Response, NextFunction } from 'express';
import { AppError } from './errorHandler';
import { HTTP_STATUS } from '../../constants';

/**
 * O pagador vem de quem está pagando: nunca é completado com os dados da conta do pedido.
 * O `code` faz o site pedir esses dados na tela.
 */
export const requirePayer = (req: Request, _res: Response, next: NextFunction) => {
  const payer = req.body?.payer;

  if (!payer?.email || !payer.identification?.number) {
    throw new AppError(
      'Informe nome, e-mail e CPF do pagador.',
      HTTP_STATUS.BAD_REQUEST,
      true,
      'PAYER_REQUIRED',
    );
  }
  next();
};
