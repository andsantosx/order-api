import { TestDataSource } from '../test-data-source';
jest.mock('../../data-source', () => ({
  AppDataSource: TestDataSource,
}));
jest.mock('../../api/services/ImageUploadService', () => ({
  uploadToImgBB: jest.fn(async () => ({ url: 'https://i.ibb.co/ficticio/1.jpg' })),
}));
jest.mock('../../api/services/productImport/renderer', () => ({
  isBrowserEnabled: () => false,
  renderPage: jest.fn(),
  RenderTimeoutError: class extends Error {},
}));

import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import sharp from 'sharp';
import request from 'supertest';
import app from '../../app';
import { env } from '../../config/env';
import { AdminAuditLog } from '../../api/entities/AdminAuditLog';
import { CartItem } from '../../api/entities/CartItem';
import { Order } from '../../api/entities/Order';
import { OrderItem } from '../../api/entities/OrderItem';
import { Product } from '../../api/entities/Product';
import { User } from '../../api/entities/User';
import { Wishlist } from '../../api/entities/Wishlist';
import { flushBackgroundTasks } from '../../utils/backgroundTasks';
import { fakeNetwork } from '../utils/fakeNetwork';

const bearer = (isAdmin: boolean, userId: string = crypto.randomUUID()) =>
  `Bearer ${jwt.sign({ userId, email: 'teste@example.com', isAdmin }, env.JWT_SECRET)}`;

describe('exclusão de produto em rascunho', () => {
  const admin = bearer(true);
  const products = () => TestDataSource.getRepository(Product);
  const newProduct = (data: Partial<Product> = {}) =>
    products().save({
      name: 'Camisa Rascunho',
      priceCents: 9900,
      currency: 'BRL',
      status: 'draft',
      ...data,
    });
  const remove = (id: string, auth = admin) =>
    request(app).delete(`/api/products/${id}`).set('Authorization', auth);
  const stored = (id: string) => products().findOne({ where: { id }, withDeleted: true });
  const audits = async (resourceId: string) => {
    await new Promise((resolve) => setImmediate(resolve));
    await flushBackgroundTasks();
    return TestDataSource.getRepository(AdminAuditLog).findBy({
      action: 'DELETE_PRODUCT',
      resourceId,
    });
  };

  it('rascunho: 204, some do admin, fica no banco como excluído e é auditado', async () => {
    const draft = await newProduct();

    const res = await remove(draft.id);
    const list = await request(app).get('/api/products/admin').set('Authorization', admin);

    expect(res.status).toBe(204);
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain(draft.id);
    expect((await stored(draft.id))?.deletedAt).toBeInstanceOf(Date);
    const [entry, ...others] = await audits(draft.id);
    expect(others).toEqual([]);
    expect(JSON.parse(String(entry.payload))).toEqual({ id: draft.id });
  });

  it('publicado: 422 NOT_DRAFT e nada muda', async () => {
    const published = await newProduct({ status: 'published' });

    const res = await remove(published.id);

    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ status: 'error', code: 'NOT_DRAFT' });
    expect(res.body.message).toMatch(/rascunho/i);
    expect(await stored(published.id)).toMatchObject({ status: 'published', deletedAt: null });
    expect(await audits(published.id)).toEqual([]);
  });

  it('sem token dá 401 e não-admin dá 403, sem excluir', async () => {
    const draft = await newProduct();

    expect((await request(app).delete(`/api/products/${draft.id}`)).status).toBe(401);
    expect((await remove(draft.id, bearer(false))).status).toBe(403);
    expect((await stored(draft.id))?.deletedAt).toBeNull();
  });

  it('inexistente, já excluído ou id que não é UUID: 404', async () => {
    const draft = await newProduct();
    await remove(draft.id);

    expect((await remove(crypto.randomUUID())).status).toBe(404);
    expect((await remove(draft.id)).status).toBe(404);
    expect((await remove('nao-e-um-id')).status).toBe(404);
  });

  it('depois de excluir, o mesmo link pode ser importado de novo', async () => {
    const url = 'https://fornecedor.example.com/excluida';
    const photo = await sharp({
      create: { width: 300, height: 300, channels: 3, background: '#ffffff' },
    })
      .jpeg()
      .toBuffer();
    const network = fakeNetwork({
      'fornecedor.example.com/excluida': {
        body: '<meta property="og:title" content="Camisa"><meta property="og:image" content="/1.jpg">',
      },
      'fornecedor.example.com/1.jpg': { type: 'image/jpeg', body: photo },
    });
    const importUrl = () =>
      request(app).post('/api/products/import').set('Authorization', admin).send({ url });

    const first = await importUrl();
    const removed = await remove(first.body.product.id);
    const second = await importUrl();
    network.restore();

    expect([first.status, removed.status, second.status]).toEqual([201, 204, 201]);
    expect(second.body.product.id).not.toBe(first.body.product.id);
  });

  it('carrinho, favoritos, pedido e relatório que apontavam para ele continuam de pé', async () => {
    const customer = await TestDataSource.getRepository(User).findOneByOrFail({ isAdmin: false });
    const auth = bearer(false, customer.id);
    // Já foi publicado e vendido; voltou a rascunho e foi excluído
    const draft = await newProduct({ name: 'Camisa Já Vendida' });
    await TestDataSource.getRepository(CartItem).save({
      userId: customer.id,
      productId: draft.id,
      size: 'M',
      quantity: 1,
    });
    const favorite = await TestDataSource.getRepository(Wishlist).save({
      user: customer,
      product: draft,
    });
    const order = await TestDataSource.getRepository(Order).save({
      user: customer,
      totalAmount: 9900,
      currency: 'BRL',
      idempotencyKey: crypto.randomUUID(),
      statusId: 3,
    });
    await TestDataSource.getRepository(OrderItem).save({
      order,
      product: draft,
      quantity: 1,
      size: 'M',
      unitPrice: 9900,
      totalPrice: 9900,
    });

    expect((await remove(draft.id)).status).toBe(204);

    const cart = await request(app).get('/api/cart').set('Authorization', auth);
    expect(cart.status).toBe(200);
    expect(JSON.stringify(cart.body)).not.toContain(draft.id);

    const one = await request(app).get(`/api/orders/${order.id}`).set('Authorization', auth);
    expect(one.status).toBe(200);
    expect(one.body.items[0].product).toMatchObject({ name: 'Camisa Já Vendida' });

    const list = await request(app).get('/api/orders').set('Authorization', auth);
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).toContain('Camisa Já Vendida');

    const best = await request(app)
      .get('/api/admin/stats/best-sellers')
      .set('Authorization', admin);
    expect(best.status).toBe(200);
    expect(JSON.stringify(best.body)).toContain('Camisa Já Vendida');

    const unfavorite = await request(app)
      .delete(`/api/profile/wishlist/${favorite.id}`)
      .set('Authorization', auth);
    expect(unfavorite.status).toBe(204);
  });
});
