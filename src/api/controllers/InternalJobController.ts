import { Request, Response, NextFunction } from 'express';
import { injectable } from 'tsyringe';
import { OrderExpirationJob } from '../jobs/OrderExpirationJob';
import { CartAbandonmentJob } from '../jobs/CartAbandonmentJob';
import { CheckoutAbandonmentJob } from '../jobs/CheckoutAbandonmentJob';
import { HTTP_STATUS } from '../../constants';
import { flushBackgroundTasks } from '../../utils/backgroundTasks';

const JOBS = new Map<string, () => Promise<boolean>>([
  ['order-expiration', () => OrderExpirationJob.checkExpirations()],
  ['cart-abandonment', () => CartAbandonmentJob.checkAbandonments()],
  ['checkout-abandonment', () => CheckoutAbandonmentJob.checkAbandonments()],
]);

@injectable()
export class InternalJobController {
  /**
   * POST /api/internal/jobs/:job
   *
   * Executa uma rotina agendada e só responde quando ela e os e-mails que gerou terminam,
   * porque o agendador pode desistir da conexão antes.
   */
  async run(req: Request, res: Response, next: NextFunction) {
    try {
      const job = String(req.params.job);
      const execute = JOBS.get(job);

      if (!execute) {
        return res
          .status(HTTP_STATUS.NOT_FOUND)
          .json({ status: 'error', message: 'Job inexistente' });
      }

      const start = Date.now();
      const ok = await execute();
      await flushBackgroundTasks();

      return res
        .status(ok ? HTTP_STATUS.OK : HTTP_STATUS.INTERNAL_SERVER_ERROR)
        .json({ job, ok, durationMs: Date.now() - start });
    } catch (error) {
      next(error);
    }
  }
}
