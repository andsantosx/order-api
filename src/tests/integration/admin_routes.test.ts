import { TestDataSource } from '../test-data-source';
jest.mock('../../data-source', () => ({
  AppDataSource: TestDataSource,
}));
jest.mock('../../api/services/ImageUploadService', () => ({
  uploadToImgBB: jest.fn().mockResolvedValue({ url: 'https://example.com/a.png' }),
}));

import crypto from 'crypto';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../../app';
import { env } from '../../config/env';
import { ProductImage } from '../../api/entities/ProductImage';
import { Product } from '../../api/entities/Product';
import { AdminAuditLog } from '../../api/entities/AdminAuditLog';
import { flushBackgroundTasks } from '../../utils/backgroundTasks';

const bearer = (isAdmin: boolean) =>
  `Bearer ${jwt.sign(
    { userId: crypto.randomUUID(), email: 'teste@example.com', isAdmin },
    env.JWT_SECRET,
  )}`;

describe('rotas restritas a administradores', () => {
  let productId: string;
  let imageId: number;

  beforeAll(async () => {
    const product = await TestDataSource.getRepository(Product).findOneByOrFail({
      name: 'Nike Air Force 1',
    });
    productId = product.id;
    const image = await TestDataSource.getRepository(ProductImage).save({
      url: 'https://example.com/original.png',
      product,
    });
    imageId = image.id;
  });

  const imageRoutes = {
    upload: () =>
      request(app)
        .post('/api/images/upload')
        .attach('image', Buffer.alloc(10), { filename: 'a.png', contentType: 'image/png' }),
    create: () =>
      request(app)
        .post(`/api/images/product/${productId}`)
        .send({ url: 'https://i.ibb.co/ficticio/nova.png', product_id: 1, display_order: 0 }),
    delete: () => request(app).delete(`/api/images/${imageId}`),
  };

  it.each(Object.keys(imageRoutes) as (keyof typeof imageRoutes)[])(
    'cliente comum recebe 403 em %s de imagem',
    async (action) => {
      const res = await imageRoutes[action]().set('Authorization', bearer(false));

      expect(res.status).toBe(403);
      expect(
        await TestDataSource.getRepository(ProductImage).findOneBy({ id: imageId }),
      ).not.toBeNull();
    },
  );

  it.each([
    ['upload', 201],
    ['create', 201],
    ['delete', 200],
  ] as const)('administrador faz %s de imagem e fica na auditoria', async (action, status) => {
    const logs = TestDataSource.getRepository(AdminAuditLog);
    const before = await logs.count();

    const res = await imageRoutes[action]().set('Authorization', bearer(true));
    await new Promise((resolve) => setImmediate(resolve));
    await flushBackgroundTasks();

    expect(res.status).toBe(status);
    expect(await logs.count()).toBe(before + 1);
  });

  it.each(['', '/sales', '/best-sellers', '/revenue', '/status-breakdown'])(
    'cliente comum recebe 403 em /api/admin/stats%s',
    async (path) => {
      const res = await request(app)
        .get(`/api/admin/stats${path}`)
        .set('Authorization', bearer(false));

      expect(res.status).toBe(403);
    },
  );

  it('as estatísticas continuam restritas mesmo sem o router /api/admin na frente', async () => {
    const express = jest.requireActual('express');
    const statsRoutes = jest.requireActual('../../api/routes/statsRoutes').default;
    const { errorHandler } = jest.requireActual('../../api/middlewares/errorHandler');
    const isolated = express().use('/stats', statsRoutes).use(errorHandler);

    const res = await request(isolated).get('/stats').set('Authorization', bearer(false));

    expect(res.status).toBe(403);
  });
});
