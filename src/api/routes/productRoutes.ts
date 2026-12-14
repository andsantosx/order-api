import { container } from 'tsyringe';
import { Router } from 'express';
import { ProductController } from '../controllers/ProductController';
import { authMiddleware } from '../middlewares/authMiddleware';
import { adminMiddleware } from '../middlewares/adminMiddleware';
import { auditMiddleware } from '../middlewares/auditMiddleware';
import { validate } from '../middlewares/validate';
import {
  createProductSchema,
  importProductSchema,
  updateProductSchema,
} from '../schemas/productSchemas';
import { optionalAuthMiddleware } from '../middlewares/optionalAuthMiddleware';
import { productImportLimiter } from '../../config/rateLimits';
import { auditSourceUrl } from '../services/productImport/normalizeUrl';

const router = Router();
const productController = container.resolve(ProductController);

// Public routes
router.get('/', productController.getAll.bind(productController));
router.get('/filters', productController.getFilters.bind(productController));
router.get(
  '/admin',
  authMiddleware,
  adminMiddleware,
  productController.getAllAdmin.bind(productController),
);
// O admin logado também vê rascunho
router.get('/:id', optionalAuthMiddleware, productController.getOne.bind(productController));

// Admin routes
router.post(
  '/',
  authMiddleware,
  adminMiddleware,
  auditMiddleware('CREATE_PRODUCT'),
  validate(createProductSchema),
  productController.create.bind(productController),
);
router.post(
  '/import',
  authMiddleware,
  adminMiddleware,
  productImportLimiter,
  auditMiddleware('IMPORT_PRODUCT', {
    includeClientErrors: true,
    payload: (req, res) => ({ url: auditSourceUrl(req.body?.url), status: res.statusCode }),
  }),
  validate(importProductSchema),
  productController.importFromUrl.bind(productController),
);
router.patch(
  '/:id',
  authMiddleware,
  adminMiddleware,
  auditMiddleware('UPDATE_PRODUCT'),
  validate(updateProductSchema),
  productController.update.bind(productController),
);
router.delete(
  '/:id',
  authMiddleware,
  adminMiddleware,
  auditMiddleware('DELETE_PRODUCT', { payload: (req) => ({ id: req.params.id }) }),
  productController.delete.bind(productController),
);

export default router;
