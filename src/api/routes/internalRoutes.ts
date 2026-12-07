import { container } from 'tsyringe';
import { Router } from 'express';
import { InternalJobController } from '../controllers/InternalJobController';
import { cronSecretMiddleware } from '../middlewares/cronSecretMiddleware';

const router = Router();
const internalJobController = container.resolve(InternalJobController);

router.post(
  '/jobs/:job',
  cronSecretMiddleware,
  internalJobController.run.bind(internalJobController),
);

export default router;
