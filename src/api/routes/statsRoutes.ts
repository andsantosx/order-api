import { container } from 'tsyringe';
import { Router } from 'express';
import { StatsController } from '../controllers/StatsController';
import { authMiddleware } from '../middlewares/authMiddleware';
import { adminMiddleware } from '../middlewares/adminMiddleware';
import { validate } from '../middlewares/validate';
import { statsOverviewSchema } from '../schemas/statsSchemas';

const router = Router();
const statsController = container.resolve(StatsController);

/**
 * Estatísticas são restritas a administradores. A trava fica aqui para não depender da ordem
 * de montagem em app.ts.
 */

router.use(authMiddleware, adminMiddleware);

// GET /api/admin/stats - Overview geral
router.get('/', statsController.getOverview.bind(statsController));

// GET /api/admin/stats/overview?from&to&status&includeCancelled&payment&search&page&limit
router.get(
  '/overview',
  validate(statsOverviewSchema),
  statsController.getDashboard.bind(statsController),
);

// GET /api/admin/stats/sales?period=30d - Vendas por período
router.get('/sales', statsController.getSalesByPeriod.bind(statsController));

// GET /api/admin/stats/best-sellers?limit=10&period=30d - Produtos mais vendidos
router.get('/best-sellers', statsController.getBestSellers.bind(statsController));

// GET /api/admin/stats/revenue?period=30d - Receita (deprecated, usar /sales)
router.get('/revenue', statsController.getRevenueStats.bind(statsController));

// GET /api/admin/stats/status-breakdown - Distribuição de status
router.get('/status-breakdown', statsController.getStatusBreakdown.bind(statsController));

export default router;
