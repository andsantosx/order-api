import { TestDataSource } from '../test-data-source';
jest.mock('../../data-source', () => ({
  AppDataSource: TestDataSource,
}));

import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import app from '../../app';
import { env } from '../../config/env';
import { CartItem } from '../../api/entities/CartItem';
import { Product } from '../../api/entities/Product';
import { User } from '../../api/entities/User';
import { OrderItem } from '../../api/entities/OrderItem';
import { seedStatuses } from '../utils/seedStatuses';
import { AddColorToProductsAndItems1796740000000 } from '../../migrations/1796740000000-AddColorToProductsAndItems';

const bearer = (isAdmin: boolean, userId: string = crypto.randomUUID()) =>
  `Bearer ${jwt.sign({ userId, email: 'teste@example.com', isAdmin }, env.JWT_SECRET)}`;

describe('cor como opção do produto', () => {
  const admin = bearer(true);
  let customer: string;
  let customerId: string;
  let categoryId: number;
  let sizeId: number;
  let sizeName: string;

  beforeAll(async () => {
    await seedStatuses(TestDataSource);
    const user = await TestDataSource.getRepository(User).findOneByOrFail({
      email: 'john@example.com',
    });
    customerId = user.id;
    customer = bearer(false, user.id);
    const base = await TestDataSource.getRepository(Product).findOneOrFail({
      where: { name: 'Nike Air Force 1' },
      relations: ['category', 'sizes', 'sizes.size'],
    });
    categoryId = base.category.id;
    sizeId = base.sizes[0].size.id;
    sizeName = base.sizes[0].size.name;
  });

  const createProduct = (body: Record<string, unknown> = {}) =>
    request(app)
      .post('/api/products')
      .set('Authorization', admin)
      .send({
        name: 'Camisa Colorida',
        priceCents: 12000,
        currency: 'BRL',
        categoryId,
        sizeIds: [sizeId],
        ...body,
      });

  const newProduct = (colors: string[]) =>
    TestDataSource.getRepository(Product).save({
      name: `Camisa ${colors.join('/') || 'lisa'}`,
      priceCents: 12000,
      currency: 'BRL',
      status: 'published',
      category: { id: categoryId },
      colors,
      sizes: [{ size: { id: sizeId } }],
    } as Product);

  const orderBody = (items: Record<string, unknown>[]) => ({
    items,
    shippingAddress: {
      street: 'Rua Teste',
      number: '123',
      city: 'Cidade',
      state: 'SP',
      zipCode: '12345-678',
      country: 'Brasil',
    },
    phone: '11999998888',
    acceptedTerms: true,
  });
  // Pedido recente do mesmo cliente com os mesmos itens é devolvido em vez de criar outro (idempotência)
  const placeOrder = async (items: Record<string, unknown>[]) => {
    await TestDataSource.query('DELETE FROM orders WHERE user_id = $1', [customerId]);
    return request(app).post('/api/orders').set('Authorization', customer).send(orderBody(items));
  };

  describe('produto (admin)', () => {
    it('cria com cores aparadas, sem vazio e sem repetido, e devolve colors', async () => {
      const res = await createProduct({
        colors: ['  Preto ', 'branco', 'PRETO', '', '   ', 'Azul  Marinho'],
      });

      expect(res.status).toBe(201);
      expect(res.body.colors).toEqual(['Preto', 'branco', 'Azul Marinho']);
    });

    it('sem colors: produto igual a hoje, colors = []', async () => {
      const res = await createProduct();

      expect(res.status).toBe(201);
      expect(res.body.colors).toEqual([]);
    });

    it('recusa mais de 12 cores e cor com mais de 30 caracteres', async () => {
      const many = await createProduct({
        colors: Array.from({ length: 13 }, (_, i) => `Cor ${i}`),
      });
      const long = await createProduct({ colors: ['x'.repeat(31)] });

      expect(many.status).toBe(400);
      expect(long.status).toBe(400);
    });

    it('PATCH troca a lista e [] zera; sem colors não mexe', async () => {
      const created = await createProduct({ colors: ['Preto'] });
      const id = created.body.id;
      const patch = (body: object) =>
        request(app).patch(`/api/products/${id}`).set('Authorization', admin).send(body);

      expect((await patch({ colors: ['Verde', 'verde', 'Rosa'] })).body.colors).toEqual([
        'Verde',
        'Rosa',
      ]);
      expect((await patch({ name: 'Outro nome' })).body.colors).toEqual(['Verde', 'Rosa']);
      expect((await patch({ colors: [] })).body.colors).toEqual([]);
    });

    it('listagem e detalhe da loja trazem colors sempre como array', async () => {
      const withColor = await newProduct(['Preto', 'Branco']);
      const plain = await newProduct([]);

      const one = await request(app).get(`/api/products/${withColor.id}`);
      const list = await request(app).get('/api/products?limit=100');
      const listed = (id: string) =>
        list.body.data.find((p: { id: string }) => p.id === id) as { colors: string[] };

      expect(one.body.colors).toEqual(['Preto', 'Branco']);
      expect(listed(withColor.id).colors).toEqual(['Preto', 'Branco']);
      expect(listed(plain.id).colors).toEqual([]);
    });
  });

  describe('foto original do produto', () => {
    const photo = 'https://i.ibb.co/x/pronta.jpg';
    const original = 'https://i.ibb.co/x/original.jpg';
    const patch = (id: string, body: object) =>
      request(app).patch(`/api/products/${id}`).set('Authorization', admin).send(body);
    const originals = async (id: string) =>
      (
        await TestDataSource.query(
          'SELECT url, original_url FROM product_images WHERE product_id = $1 ORDER BY position',
          [id],
        )
      ).map((r: { url: string; original_url: string | null }) => [r.url, r.original_url]);

    it('grava originalUrl; foto só com URL fica null (formato antigo continua valendo)', async () => {
      const other = 'https://i.ibb.co/x/outra.jpg';
      const res = await createProduct({ images: [{ url: photo, originalUrl: original }, other] });

      expect(res.status).toBe(201);
      expect(await originals(res.body.id)).toEqual([
        [photo, original],
        [other, null],
      ]);
    });

    it('originalUrl não sai em nenhuma resposta pública de produto', async () => {
      const res = await createProduct({
        name: 'Camisa Foto Original',
        images: [{ url: photo, originalUrl: original }],
      });
      const id = res.body.id;

      const detail = await request(app).get(`/api/products/${id}`);
      const list = await request(app).get('/api/products').query({ search: 'Foto Original' });

      expect(detail.status).toBe(200);
      expect(detail.body.images).toEqual([expect.objectContaining({ url: photo })]);
      expect(list.body.data).toHaveLength(1);
      expect(JSON.stringify([res.body, detail.body, list.body])).not.toContain(original);
      expect(JSON.stringify([detail.body, list.body])).not.toContain('originalUrl');
      // continua gravada no banco
      expect(await originals(id)).toEqual([[photo, original]]);
    });

    it('PATCH que reenvia só as URLs preserva a original; foto nova entra com a dela', async () => {
      const created = await createProduct({ images: [{ url: photo, originalUrl: original }] });
      const id = created.body.id;
      const fresh = 'https://i.ibb.co/x/nova.jpg';
      const freshOriginal = 'https://i.ibb.co/x/nova-original.jpg';

      const res = await patch(id, { images: [fresh, photo] });
      expect(res.status).toBe(200);
      expect(await originals(id)).toEqual([
        [fresh, null],
        [photo, original],
      ]);

      await patch(id, { images: [{ url: fresh, originalUrl: freshOriginal }, photo] });
      expect(await originals(id)).toEqual([
        [fresh, freshOriginal],
        [photo, original],
      ]);
    });

    it('recusa originalUrl que não seja URL de imagem válida', async () => {
      const res = await createProduct({
        images: [{ url: photo, originalUrl: 'javascript:alert(1)' }],
      });

      expect(res.status).toBe(400);
    });
  });

  describe('carrinho', () => {
    it('grava a cor do item e devolve no carrinho; sem cor fica null', async () => {
      const product = await newProduct(['Preto', 'Branco']);
      const sync = await request(app)
        .post('/api/cart/sync')
        .set('Authorization', customer)
        .send({
          items: [
            { productId: product.id, size: sizeName, quantity: 1, color: 'Preto' },
            { productId: product.id, size: sizeName, quantity: 2, color: 'Branco' },
            { productId: product.id, size: sizeName, quantity: 1 },
          ],
        });
      const cart = await request(app).get('/api/cart').set('Authorization', customer);

      expect(sync.status).toBe(200);
      const colors = (cart.body as { color: string | null; quantity: number }[])
        .map((i) => `${i.color}:${i.quantity}`)
        .sort();
      expect(colors).toEqual(['Branco:2', 'Preto:1', 'null:1']);
      const stored = await TestDataSource.getRepository(CartItem).findBy({ userId: customerId });
      expect(stored.map((i) => i.color).sort()).toEqual(['Branco', 'Preto', null]);
    });

    it('recusa cor com mais de 30 caracteres', async () => {
      const product = await newProduct(['Preto']);
      const res = await request(app)
        .post('/api/cart/sync')
        .set('Authorization', customer)
        .send({
          items: [{ productId: product.id, size: sizeName, quantity: 1, color: 'x'.repeat(31) }],
        });

      expect(res.status).toBe(400);
    });
  });

  describe('pedido', () => {
    it('produto com cor: grava o nome canônico do produto (sem diferenciar maiúscula)', async () => {
      const product = await newProduct(['Azul Marinho', 'Branco']);

      const res = await placeOrder([
        { productId: product.id, quantity: 1, size: sizeId, color: ' azul marinho ' },
        { productId: product.id, quantity: 1, size: sizeId, color: 'BRANCO' },
      ]);

      expect(res.status).toBe(201);
      const colors = res.body.order.items.map((i: { color: string }) => i.color).sort();
      expect(colors).toEqual(['Azul Marinho', 'Branco']);
      const stored = await TestDataSource.getRepository(OrderItem).find({
        where: { order: { id: res.body.order.id } },
      });
      expect(stored.map((i) => i.color).sort()).toEqual(['Azul Marinho', 'Branco']);
    });

    it('produto com cor: pedido sem cor ou com cor fora da lista → 400 em português', async () => {
      const product = await newProduct(['Preto', 'Branco']);

      const missing = await placeOrder([{ productId: product.id, quantity: 1, size: sizeId }]);
      const invalid = await placeOrder([
        { productId: product.id, quantity: 1, size: sizeId, color: 'Vermelho' },
      ]);

      for (const res of [missing, invalid]) {
        expect(res.status).toBe(400);
        expect(JSON.stringify(res.body)).toContain(`Escolha uma cor válida para ${product.name}`);
      }
    });

    it('produto sem cor: cor enviada é ignorada e grava null', async () => {
      const product = await newProduct([]);

      const plain = await placeOrder([{ productId: product.id, quantity: 1, size: sizeId }]);
      const ignored = await placeOrder([
        { productId: product.id, quantity: 1, size: sizeId, color: 'Preto' },
      ]);

      expect(plain.status).toBe(201);
      expect(plain.body.order.items[0].color).toBeNull();
      expect(ignored.status).toBe(201);
      expect(ignored.body.order.items[0].color).toBeNull();
    });

    it('color aparece no detalhe do pedido para o cliente e para o admin', async () => {
      const product = await newProduct(['Preto']);
      const created = await placeOrder([
        { productId: product.id, quantity: 1, size: sizeId, color: 'preto' },
      ]);
      const id = created.body.order.id;

      const asOwner = await request(app).get(`/api/orders/${id}`).set('Authorization', customer);
      const asAdmin = await request(app).get(`/api/orders/${id}`).set('Authorization', admin);
      const list = await request(app).get('/api/orders').set('Authorization', admin);

      const asGuest = await request(app).get(`/api/orders/${id}`);

      expect(asGuest.body.restricted).toBe(true);
      expect(asGuest.body.items[0].color).toBe('Preto');
      expect(asOwner.body.items[0].color).toBe('Preto');
      expect(asAdmin.body.items[0].color).toBe('Preto');
      const inList =
        list.body.data?.find?.((o: { id: string }) => o.id === id) ??
        list.body.find?.((o: { id: string }) => o.id === id);
      expect(inList.items[0].color).toBe('Preto');
    });
  });

  it('a migration desfaz e refaz sem perder dados e bate com as entidades', async () => {
    const product = await newProduct(['Preto']);
    const migration = new AddColorToProductsAndItems1796740000000();
    const runner = TestDataSource.createQueryRunner();
    const columns = async () =>
      (
        await TestDataSource.query(
          `SELECT table_name || '.' || column_name AS name FROM information_schema.columns
           WHERE column_name IN ('colors', 'color', 'original_url')
             AND table_name IN ('products', 'cart_items', 'order_items', 'product_images')`,
        )
      )
        .map((c: { name: string }) => c.name)
        .sort();

    await migration.down(runner);
    const afterDown = await columns();
    await migration.up(runner);
    await migration.up(runner); // IF NOT EXISTS: rodar de novo não quebra
    const afterUp = await columns();
    await runner.release();

    expect(afterDown).toEqual([]);
    expect(afterUp).toEqual([
      'cart_items.color',
      'order_items.color',
      'product_images.original_url',
      'products.colors',
    ]);
    // Produto sem cor continua funcionando: o padrão do banco é {}
    const [{ colors }] = await TestDataSource.query(
      `INSERT INTO products (name, price_cents, currency, status) VALUES ('Sem cor', 100, 'BRL', 'published') RETURNING colors`,
    );
    expect(colors).toEqual([]);
    const diff = await TestDataSource.driver.createSchemaBuilder().log();
    expect(
      diff.upQueries.map((q) => q.query).filter((q) => /"(colors?|original_url)"/.test(q)),
    ).toEqual([]);
    expect(product.colors).toEqual(['Preto']);
  });
});
