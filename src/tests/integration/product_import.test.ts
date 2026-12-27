import { TestDataSource } from '../test-data-source';
jest.mock('../../data-source', () => ({
  AppDataSource: TestDataSource,
}));
jest.mock('../../api/services/ImageUploadService', () => {
  let count = 0;
  return {
    uploadToImgBB: jest.fn(async () => ({ url: `https://i.ibb.co/ficticio/${++count}.jpg` })),
  };
});
// O navegador tem teste próprio; aqui o fluxo não abre Chromium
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
import { Product } from '../../api/entities/Product';
import { User } from '../../api/entities/User';
import { uploadToImgBB } from '../../api/services/ImageUploadService';
import { transport } from '../../api/services/productImport/safeFetch';
import { ProductService } from '../../api/services/ProductService';
import { WishlistService } from '../../api/services/WishlistService';
import { AddProductStatusAndSourceUrl1796730000000 } from '../../migrations/1796730000000-AddProductStatusAndSourceUrl';
import { flushBackgroundTasks } from '../../utils/backgroundTasks';
import { fakeNetwork, FakeRoute } from '../utils/fakeNetwork';

const bearer = (isAdmin: boolean, userId: string = crypto.randomUUID()) =>
  `Bearer ${jwt.sign({ userId, email: 'teste@example.com', isAdmin }, env.JWT_SECRET)}`;

const page = (name: string, price = '149,90', sizes = ['M', 'XXXG']) => ({
  type: 'text/html',
  body: `<script type="application/ld+json">${JSON.stringify({
    '@type': 'ProductGroup',
    name,
    description: 'Produto de teste',
    image: ['https://cdn.example.com/1.jpg', 'https://cdn.example.com/2.jpg'],
    offers: price ? { price, priceCurrency: 'BRL' } : undefined,
    hasVariant: sizes.map((size) => ({ '@type': 'Product', size })),
  })}</script>`,
});

describe('importação de produto por link', () => {
  let network: ReturnType<typeof fakeNetwork>;
  let draftId: string;
  let customerId: string;
  const link = 'https://fornecedor.example.com/camisa';
  const routes: Record<string, FakeRoute> = {};
  const admin = bearer(true);
  const importUrl = (url: string, auth = admin) =>
    request(app).post('/api/products/import').set('Authorization', auth).send({ url });

  beforeAll(async () => {
    const photo = await sharp({
      create: { width: 300, height: 300, channels: 3, background: '#ffffff' },
    })
      .jpeg()
      .toBuffer();
    Object.assign(routes, {
      'cdn.example.com/1.jpg': { type: 'image/jpeg', body: photo },
      'cdn.example.com/2.jpg': { type: 'image/jpeg', body: photo },
      'fornecedor.example.com/camisa': page('Camisa Importada'),
      'fornecedor.example.com/colorida': {
        type: 'text/html',
        body: `<script type="application/ld+json">${JSON.stringify({
          '@type': 'ProductGroup',
          name: 'Camisa Colorida',
          image: ['https://cdn.example.com/1.jpg'],
          offers: { price: '99,90', priceCurrency: 'BRL' },
          hasVariant: [
            { '@type': 'Product', size: 'M', color: 'Preto' },
            { '@type': 'Product', size: 'G', color: 'preto' },
            { '@type': 'Product', size: 'M', color: 'Branco' },
          ],
        })}</script>`,
      },
      'fornecedor.example.com/corrida': page('Camisa Corrida'),
      'fornecedor.example.com/demorado-foto': page('Camisa Foto Demorada'),
      'fornecedor.example.com/demorado-banco': page('Camisa Banco Demorado'),
      'fornecedor.example.com/sem-preco': page('Camisa Sem Preço', '', []),
      'fornecedor.example.com/sem-foto': {
        type: 'text/html',
        body: '<meta property="og:title" content="Sem Foto"><meta property="og:image" content="/nao-existe.jpg">',
      },
      'fornecedor.example.com/so-tags': page('&amp;lt;br&amp;gt;'),
      // Arquivos que o sharp abriria, mas que a assinatura dos bytes recusa antes
      'cdn.example.com/arte.svg': {
        type: 'image/jpeg',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300"/></svg>',
      },
      'cdn.example.com/foto.avif': {
        type: 'image/jpeg',
        body: await sharp(photo).avif().toBuffer(),
      },
      'cdn.example.com/foto.heic': {
        type: 'image/jpeg',
        body: Buffer.from('\0\0\0\x18ftypheic\0\0\0\0mif1heic', 'latin1'),
      },
      'fornecedor.example.com/foto-recusada': {
        type: 'text/html',
        body: `<script type="application/ld+json">${JSON.stringify({
          '@type': 'Product',
          name: 'Camisa Foto Recusada',
          image: ['arte.svg', 'foto.avif', 'foto.heic'].map(
            (file) => `https://cdn.example.com/${file}`,
          ),
        })}</script>`,
      },
      'fornecedor.example.com/institucional': { type: 'text/html', body: '<title>Sobre</title>' },
      'fornecedor.example.com/bloqueado': { status: 403 },
      'fornecedor.example.com/arquivo.pdf': { type: 'application/pdf', body: '%PDF' },
    });
    customerId = (await TestDataSource.getRepository(User).findOneByOrFail({ isAdmin: false })).id;
  });

  beforeEach(() => {
    network = fakeNetwork(routes, { 'interno.example.com': '10.0.0.8' });
  });

  afterEach(() => network.restore());

  describe('acesso', () => {
    it.each([
      ['POST', '/api/products/import'],
      ['GET', '/api/products/admin'],
    ])('%s %s exige administrador', async (method, path) => {
      const call = () =>
        method === 'POST' ? request(app).post(path).send({ url: link }) : request(app).get(path);

      expect((await call()).status).toBe(401);
      expect((await call().set('Authorization', bearer(false))).status).toBe(403);
      expect(network.requests).toEqual([]);
    });
  });

  it('cria o rascunho com fotos no ImgBB, sem remove.bg, e registra na auditoria', async () => {
    const audit = TestDataSource.getRepository(AdminAuditLog);

    const res = await importUrl(link);
    await new Promise((resolve) => setImmediate(resolve));
    await flushBackgroundTasks();

    expect(res.status).toBe(201);
    expect(res.body.product).toMatchObject({
      name: 'Camisa Importada',
      status: 'draft',
      priceCents: 14990,
      sourceUrl: link,
    });
    expect(res.body.product.images).toHaveLength(2);
    expect(res.body.product.images[0].url).toMatch(/^https:\/\/i\.ibb\.co\//);
    expect(res.body.product.sizes.map((s: { size: { name: string } }) => s.size.name)).toEqual([
      'M',
    ]);
    expect(res.body.warnings).toEqual(['Tamanhos que a loja não tem cadastrados: XXXG.']);
    expect(res.body.missing).toEqual([]);
    expect(uploadToImgBB).toHaveBeenCalledWith(
      expect.any(Buffer),
      'image/jpeg',
      expect.any(String),
      { removeBackground: false },
    );
    expect(await audit.countBy({ action: 'IMPORT_PRODUCT' })).toBe(1);
    draftId = res.body.product.id;
  });

  it('preenche colors com as cores das variações da loja de origem', async () => {
    const res = await importUrl('https://fornecedor.example.com/colorida');

    expect(res.status).toBe(201);
    expect(res.body.product.colors).toEqual(['Preto', 'Branco']);
  });

  it('sem cor na origem, colors fica vazio', async () => {
    expect(
      (await TestDataSource.getRepository(Product).findOneByOrFail({ id: draftId })).colors,
    ).toEqual([]);
  });

  it('não importa o mesmo link duas vezes', async () => {
    const res = await importUrl(`${link}/?utm_source=anuncio#fotos`);

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'DUPLICATE_SOURCE', productId: draftId });
  });

  it('álbum da Yupoo: o link sem parâmetros importa e com parâmetros é o mesmo produto', async () => {
    const album = 'https://loja.x.yupoo.com/albums/555';
    routes['loja.x.yupoo.com/albums/555?uid=1'] = {
      body:
        '<h1 class="showalbumheader__gallerytitle">￥158 Camisa Yupoo</h1>' +
        '<img class="image__img" data-src="https://photo.yupoo.com/loja/a1/big.jpg">',
    };
    routes['photo.yupoo.com/loja/a1/big.jpg'] = routes['cdn.example.com/1.jpg'];

    const first = await importUrl(album);
    const second = await importUrl(`${album}?uid=1&isSubCate=false&referrercate=4970118`);

    expect(first.status).toBe(201);
    expect(first.body.product).toMatchObject({
      name: 'Camisa Yupoo',
      sourceUrl: `${album}?uid=1`,
    });
    expect(first.body.product.images).toHaveLength(1);
    expect(first.body.warnings).toEqual(expect.arrayContaining([expect.stringContaining('￥158')]));
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({
      code: 'DUPLICATE_SOURCE',
      productId: first.body.product.id,
    });
  });

  it('na corrida entre dois imports, o índice único decide e responde 409', async () => {
    const url = 'https://fornecedor.example.com/corrida';
    const first = await importUrl(url);
    const spy = jest
      .spyOn(ProductService.prototype, 'findIdBySourceUrl')
      .mockResolvedValueOnce(undefined);

    const second = await importUrl(url);
    spy.mockRestore();

    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({
      code: 'DUPLICATE_SOURCE',
      productId: first.body.product.id,
    });
  });

  it.each([
    ['nao-e-um-link', 'INVALID_URL'],
    ['http://interno.example.com/p', 'BLOCKED_ADDRESS'],
    ['http://169.254.169.254/latest', 'BLOCKED_ADDRESS'],
    ['https://fornecedor.example.com/nao-existe', 'FETCH_FAILED'],
    ['https://fornecedor.example.com/bloqueado', 'FETCH_BLOCKED'],
    ['https://fornecedor.example.com/arquivo.pdf', 'NOT_HTML'],
    ['https://fornecedor.example.com/institucional', 'NO_PRODUCT_DATA'],
  ])('responde 422 para %s (%s)', async (url, code) => {
    const res = await importUrl(url);

    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ status: 'error', code });
    expect(res.body.message).toMatch(/cadastre/i);
  });

  it('cria o rascunho mesmo sem foto copiada e diz o motivo', async () => {
    const res = await importUrl('https://fornecedor.example.com/sem-foto');

    expect(res.status).toBe(201);
    expect(res.body.product.images).toEqual([]);
    expect(res.body.missing).toContainEqual({ field: 'images', reason: 'image_download_failed' });
    expect(res.body.missing).toContainEqual({ field: 'price', reason: 'not_found' });
  });

  it('recusa foto SVG, AVIF e HEIC sem mandar ao ImgBB', async () => {
    jest.mocked(uploadToImgBB).mockClear();

    const res = await importUrl('https://fornecedor.example.com/foto-recusada');

    expect(res.status).toBe(201);
    expect(res.body.product.images).toEqual([]);
    expect(res.body.missing).toContainEqual({ field: 'images', reason: 'image_download_failed' });
    expect(network.requests).toContain('cdn.example.com/arte.svg');
    expect(uploadToImgBB).not.toHaveBeenCalled();
  });

  it.each([
    ['a foto chega depois do corte', 'demorado-foto', 0, 60_000],
    ['a consulta ao banco também conta no tempo', 'demorado-banco', 35_000, 20_000],
  ])('não envia ao ImgBB quando %s', async (_, path, database, download) => {
    jest.mocked(uploadToImgBB).mockClear();
    const realNow = Date.now;
    let elapsed = 0;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + elapsed);
    const lookup = jest
      .spyOn(ProductService.prototype, 'assertNewSource')
      .mockImplementationOnce(async () => {
        elapsed = database;
      });
    const send = jest.mocked(transport.request).getMockImplementation()!;
    jest.mocked(transport.request).mockImplementation((url, options, onResponse) => {
      if (url.host === 'cdn.example.com') elapsed = database + download;
      return send(url, options, onResponse);
    });

    const res = await importUrl(`https://fornecedor.example.com/${path}`);
    clock.mockRestore();
    lookup.mockRestore();

    expect(res.status).toBe(201);
    expect(uploadToImgBB).not.toHaveBeenCalled();
    expect(res.body.warnings).toContain('2 fotos não copiadas por tempo');
  });

  it('nome feito só de tags fica vazio e entra em missing', async () => {
    const res = await importUrl('https://fornecedor.example.com/so-tags');

    expect(res.status).toBe(201);
    expect(res.body.product.name).toBe('');
    expect(res.body.missing).toContainEqual({ field: 'name', reason: 'not_found' });
    const publish = await request(app)
      .patch(`/api/products/${res.body.product.id}`)
      .set('Authorization', admin)
      .send({ status: 'published' });
    expect(publish.status).toBe(422);
    expect(publish.body.missing).toContain('name');
  });

  it('audita o import recusado, com o link sem rastreadores', async () => {
    const audit = TestDataSource.getRepository(AdminAuditLog);
    await audit.clear();

    const res = await importUrl('http://interno.example.com/p?utm_source=x&gclid=1&fbclid=2');
    await new Promise((resolve) => setImmediate(resolve));
    await flushBackgroundTasks();

    expect(res.status).toBe(422);
    const rows = await audit.findBy({ action: 'IMPORT_PRODUCT' });
    expect(rows.map((row) => JSON.parse(row.payload as unknown as string))).toEqual([
      { url: 'http://interno.example.com/p', status: 422 },
    ]);
  });

  it('no cadastro manual, o índice único do link também responde 409', async () => {
    const { category, sizes } = await TestDataSource.getRepository(Product).findOneOrFail({
      where: { status: 'published' },
      relations: ['category', 'sizes', 'sizes.size'],
    });
    const body = {
      name: 'Camisa Manual',
      priceCents: 9990,
      currency: 'BRL',
      categoryId: category!.id,
      sizeIds: [sizes![0].size!.id],
      sourceUrl: `${link}?utm_source=x`,
    };
    const spy = jest
      .spyOn(ProductService.prototype, 'findIdBySourceUrl')
      .mockResolvedValueOnce(undefined);

    const res = await request(app).post('/api/products').set('Authorization', admin).send(body);
    spy.mockRestore();

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'DUPLICATE_SOURCE', productId: draftId });
  });

  describe('o rascunho fica fora da loja', () => {
    const ids = (res: request.Response) => res.body.data.map((p: { id: string }) => p.id);

    it('GET /products/:id dá 404 para quem não é admin', async () => {
      for (const auth of [undefined, bearer(false), 'Bearer invalido']) {
        const call = request(app).get(`/api/products/${draftId}`);
        const res = await (auth ? call.set('Authorization', auth) : call);

        expect(res.status).toBe(404);
      }
    });

    it('GET /products/:id devolve o rascunho para o admin', async () => {
      const res = await request(app).get(`/api/products/${draftId}`).set('Authorization', admin);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id: draftId, status: 'draft', sourceUrl: link });
    });

    it('não aparece na lista pública, mesmo pedindo status, só na do admin', async () => {
      const list = await request(app).get('/api/products?limit=100&status=all');
      const all = await request(app)
        .get('/api/products/admin?limit=100')
        .set('Authorization', admin);
      const drafts = await request(app)
        .get('/api/products/admin?limit=100&status=draft')
        .set('Authorization', admin);

      expect(ids(list)).not.toContain(draftId);
      expect(ids(all)).toContain(draftId);
      expect(all.body.data.length).toBeGreaterThan(drafts.body.data.length);
      expect(drafts.body.data.every((p: Product) => p.status === 'draft')).toBe(true);
    });

    it('é recusado no carrinho, no pedido e na lista de desejos', async () => {
      const item = { productId: draftId, size: 'M', quantity: 1 };

      const cart = await request(app)
        .post('/api/cart/sync')
        .set('Authorization', bearer(false, customerId))
        .send({ items: [item] });
      const order = await request(app)
        .post('/api/orders')
        .set('Authorization', bearer(false, customerId))
        .send({
          guestName: 'Cliente Ficticio',
          guestEmail: 'ficticio@example.com',
          phone: '11900000000',
          acceptedTerms: true,
          items: [item],
          shippingAddress: {
            street: 'Rua de Teste',
            number: '1',
            neighborhood: 'Centro',
            city: 'Cidade',
            state: 'SP',
            zipCode: '01000-000',
          },
        });

      expect(cart.status).toBe(400);
      expect(order.body).toMatchObject({ message: `Produto ${draftId} não encontrado` });
      expect(order.status).toBe(404);
      await expect(
        TestDataSource.manager.transaction(async () => {
          const { container } = await import('tsyringe');
          await container.resolve(WishlistService).addToWishlist(customerId, draftId);
        }),
      ).rejects.toMatchObject({ statusCode: 404 });
    });

    it('não vaza pelas rotas de imagem e categoria', async () => {
      const anonymous = await request(app).get(`/api/images/product/${draftId}`);
      const asAdmin = await request(app)
        .get(`/api/images/product/${draftId}`)
        .set('Authorization', admin);
      const categories = await request(app).get('/api/categories');
      const brands = await request(app).get('/api/brands');

      expect(anonymous.body).toEqual([]);
      expect(asAdmin.body).toHaveLength(2);
      expect(JSON.stringify([categories.body, brands.body])).not.toContain(draftId);
    });
  });

  it('só publica com nome, preço e foto', async () => {
    const imported = await importUrl('https://fornecedor.example.com/sem-preco');
    const id = imported.body.product.id;
    const patch = (body: object) =>
      request(app).patch(`/api/products/${id}`).set('Authorization', admin).send(body);

    const refused = await patch({ status: 'published' });
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({ code: 'NOT_READY', missing: ['price'] });

    const published = await patch({ status: 'published', priceCents: 9990 });
    expect(published.status).toBe(200);
    expect(published.body.status).toBe('published');

    const publicView = await request(app).get(`/api/products/${id}`);
    expect(publicView.status).toBe(200);
    expect(publicView.body.sourceUrl).toBeUndefined();
    const list = await request(app).get('/api/products?limit=100');
    expect(list.body.data.map((p: Product) => p.id)).toContain(id);
  });

  it('a migration desfaz e refaz, mantendo os produtos antigos publicados', async () => {
    const migration = new AddProductStatusAndSourceUrl1796730000000();
    const runner = TestDataSource.createQueryRunner();
    const products = TestDataSource.getRepository(Product);
    const published = await products.countBy({ status: 'published' });

    await migration.down(runner);
    await migration.up(runner);
    await runner.release();

    // Rascunho vira excluído no rollback: nunca aparece na loja
    expect(await products.countBy({ status: 'published' })).toBe(published);
    expect(await products.findOneBy({ id: draftId })).toBeNull();
    // O que a migration cria é o que a entidade declara
    const diff = await TestDataSource.driver.createSchemaBuilder().log();
    expect(diff.upQueries.map((q) => q.query).filter((q) => /"products"/.test(q))).toEqual([]);
  });
});
