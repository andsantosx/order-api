import { extractProduct, loadPage } from '../../api/services/productImport/extractProduct';
import { woocommerce } from '../../api/services/productImport/platforms/woocommerce';
import {
  extractFromUrl,
  NoProductError,
  NotHtmlError,
} from '../../api/services/productImport/extractFromUrl';
import { imageKey } from '../../api/services/productImport/merge';
import { RenderTimeoutError, visibleProduct } from '../../api/services/productImport/renderer';
import { parsePriceToCents } from '../../api/services/productImport/values';
import { fakeNetwork, fixture, htmlRoute } from '../utils/fakeNetwork';

const PAGE = 'https://loja.example.com/produto';
const extract = (name: string, url = PAGE) => extractProduct(fixture(name), url);
const emptyPage = (path: string) => loadPage('', `https://loja.example.com${path}`);
const json = (name: string) => ({ type: 'application/json', body: fixture(name) });

let network: ReturnType<typeof fakeNetwork> | undefined;
afterEach(() => {
  network?.restore();
  network = undefined;
});

describe('preço em centavos', () => {
  it.each([
    ['R$ 1.299,90', 129990],
    ['1,299.90', 129990],
    ['1299.90', 129990],
    ['1.299', 129900],
    ['59,9', 5990],
    [1299.9, 129990],
    ['R$ 0,00', undefined],
    ['grátis', undefined],
  ])('%s', (value, cents) => {
    expect(parsePriceToCents(value)).toBe(cents);
  });
});

describe('dados abertos (camada 1)', () => {
  it('lê JSON-LD com preço brasileiro e fotos relativas', () => {
    const product = extract('jsonld-simple.html');

    expect(product).toMatchObject({
      name: 'Camiseta Teste',
      description: 'Malha de algodão & gola redonda.',
      priceCents: 129990,
      currency: 'BRL',
      images: [
        'https://loja.example.com/fotos/frente.jpg',
        'https://cdn.example.com/fotos/costas.jpg',
      ],
    });
    expect(product.layers).toMatchObject({ name: 'json-ld', price: 'json-ld' });
  });

  it('acha o produto dentro de @graph e usa o menor preço do AggregateOffer', () => {
    expect(extract('jsonld-graph.html')).toMatchObject({
      name: 'Moletom Teste',
      priceCents: 18990,
      images: ['https://cdn.example.com/moletom.jpg'],
    });
  });

  it('junta as variações de um ProductGroup', () => {
    const product = extract('jsonld-productgroup.html');

    expect(product.priceCents).toBe(8990);
    expect(product.sizes).toEqual(['P', 'M', 'XXXG']);
    expect(product.images).toHaveLength(2);
    expect(product.variants[1]).toEqual({ size: 'M', color: 'Azul', priceCents: 8990 });
  });

  it('não trata o público do produto como tamanho', () => {
    const html = `<script type="application/ld+json">
      {"@type":"Product","name":"Camiseta","size":"Adulto"}</script>`;

    expect(extractProduct(html, PAGE).sizes).toEqual([]);
  });

  it('usa OpenGraph e tira o nome da loja do título', () => {
    expect(extract('opengraph.html')).toMatchObject({
      name: 'Boné Teste',
      priceCents: 5990,
      images: ['https://cdn.example.com/bone.jpg'],
      layers: { name: 'opengraph', price: 'opengraph' },
    });
  });

  it('usa microdados e meta tags', () => {
    expect(extract('microdata.html')).toMatchObject({
      name: 'Meia Teste',
      description: 'Par de meias',
      priceCents: 1990,
      images: ['https://loja.example.com/meia.jpg'],
    });
  });

  it('não inventa produto numa página sem dados', () => {
    const product = extract('no-data.html');

    expect(product.name).toBeUndefined();
    expect(product.priceCents).toBeUndefined();
  });
});

describe('leitores de plataforma (camada 2)', () => {
  it('Nuvemshop: variações e galeria deixadas no HTML, sem repetir a mesma foto', () => {
    const product = extract('nuvemshop.html');

    expect(product).toMatchObject({ name: 'Vestido Nuvem', priceCents: 14990, sizes: ['P', 'M'] });
    expect(product.images).toEqual(['https://cdn.nuvemshop.example.com/vestido-1024-1024.jpg']);
    expect(product.variants[0].color).toBe('Vermelho');
    expect(product.layers.price).toBe('nuvemshop');
  });

  it('Mercado Livre: galeria, tamanhos e descrição do anúncio', () => {
    const product = extract('mercadolivre.html', 'https://www.mercadolivre.com.br/camisa/p/MLB1');

    expect(product.images).toHaveLength(2);
    expect(product.sizes).toEqual(['M', 'G']);
    expect(product.description).toBe('Tecido leve');
    expect(product.layers).toMatchObject({ price: 'json-ld', sizes: 'mercadolivre' });
  });

  it('estado embutido (__NEXT_DATA__): pega o produto da página, não o relacionado', () => {
    expect(extract('next-data.html')).toMatchObject({
      name: 'Calça Next',
      priceCents: 15990,
      sizes: ['38', '40'],
      images: ['https://loja.example.com/calca-1.jpg', 'https://loja.example.com/calca-2.jpg'],
      layers: { price: 'embedded' },
    });
  });

  it('estado embutido: lê os tamanhos do seletor separado do produto', () => {
    const state = {
      record: {
        groupView: {
          groupOneId: 'color',
          groupTwoId: 'size',
          groupOne: [
            {
              name: 'Preto',
              type: 'color',
              refs: [
                { name: 'P', type: 'size' },
                { name: 'M', type: 'size' },
              ],
            },
          ],
        },
      },
    };

    const data = extractProduct(
      `<h1>Camiseta</h1><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(state)}</script>`,
      'https://loja.example.com/p',
    );

    expect(data.sizes).toEqual(['P', 'M']);
    expect(data.layers.sizes).toBe('embedded');
  });

  it('Shopify: JSON público /products/<handle>.js', async () => {
    network = fakeNetwork({
      'loja.example.com/products/jaqueta': htmlRoute('shopify.html'),
      'loja.example.com/products/jaqueta.js': json('shopify-product.json'),
    });

    const { data } = await extractFromUrl('https://loja.example.com/products/jaqueta', {
      renderer: null,
    });

    expect(data).toMatchObject({ priceCents: 24990, currency: 'BRL', sizes: ['M', 'G'] });
    expect(data.images).toHaveLength(2);
    expect(data.layers.price).toBe('shopify');
  });

  it('VTEX: API pública de catálogo', async () => {
    network = fakeNetwork({
      'loja.example.com/tenis/p': htmlRoute('vtex.html'),
      'loja.example.com/api/catalog_system/pub/products/search/tenis/p': json('vtex-search.json'),
    });

    const { data, missing } = await extractFromUrl('https://loja.example.com/tenis/p', {
      renderer: null,
    });

    expect(data).toMatchObject({ name: 'Tênis VTEX', priceCents: 29990, sizes: ['39', '40'] });
    expect(data.images).toHaveLength(1);
    expect(missing).toEqual([]);
  });

  it('WooCommerce: formulário da página e Store API', async () => {
    network = fakeNetwork({
      'loja.example.com/produto/saia-woo': htmlRoute('woocommerce.html'),
      'loja.example.com/wp-json/wc/store/products?slug=saia-woo': json('woocommerce-store.json'),
    });

    const { data } = await extractFromUrl('https://loja.example.com/produto/saia-woo', {
      renderer: null,
    });

    expect(data).toMatchObject({ name: 'Saia Woo', priceCents: 7990, description: 'Saia midi' });
    expect(data.sizes).toEqual(['GG', 'G']);
    expect(data.images).toHaveLength(1);
  });

  it('WooCommerce: usa o produto pai quando a variação vem primeiro', async () => {
    network = fakeNetwork({
      'loja.example.com/produto/camiseta-woo': {
        type: 'text/html',
        body: '<link href="/wp-content/plugins/woocommerce/a.css"><h1>Camiseta Woo</h1>',
      },
      'loja.example.com/wp-json/wc/store/products?slug=camiseta-woo': json(
        'woocommerce-variation-first.json',
      ),
    });

    const { data } = await extractFromUrl('https://loja.example.com/produto/camiseta-woo', {
      renderer: null,
    });

    expect(data).toMatchObject({ priceCents: 3990, priceVaries: true, currency: 'BRL' });
    expect(data.images).toEqual([
      'https://loja.example.com/wp-content/uploads/frente.jpg',
      'https://loja.example.com/wp-content/uploads/costas.jpg',
    ]);
    expect(data.sizes).toEqual(['G', 'GG', 'M', 'P']);
    expect(data.variants).toEqual([{ size: 'M', color: 'Off-white' }]);
  });

  it.each([
    ['Cor', true],
    ['Cores', true],
    ['Color', true],
    [' Colour ', true],
    ['Corte', false],
    ['Cordão', false],
  ])('WooCommerce: o atributo "%s" é cor? %s', async (name, isColor) => {
    const product = await woocommerce.fromApi!(emptyPage('/produto/x'), async () => [
      {
        slug: 'x',
        attributes: [{ name, terms: [{ name: 'Azul', slug: 'azul' }] }],
        variations: [{ attributes: [{ name, value: 'azul' }] }],
      },
    ]);

    expect(product.variants).toEqual(isColor ? [{ color: 'Azul' }] : []);
  });

  it('reconhece a mesma foto em tamanhos diferentes', () => {
    expect(imageKey('https://a.com/x_800x.jpg?v=1')).toBe(imageKey('https://a.com/x.jpg?v=2'));
  });
});

describe('navegador (camada 3) e campos que faltam', () => {
  const url = 'https://loja.example.com/vitrine';

  it('só chama o navegador quando falta o essencial e marca a camada', async () => {
    network = fakeNetwork({ 'loja.example.com/vitrine': htmlRoute('no-data.html') });
    const renderer = jest.fn().mockResolvedValue({
      html: '<html></html>',
      dom: visibleProduct(
        {
          name: 'Item Renderizado',
          price: 'R$ 45,00',
          images: ['/a.jpg'],
          sizes: ['P', 'Comprar'],
        },
        url,
      ),
    });

    const result = await extractFromUrl(url, { renderer });

    expect(renderer).toHaveBeenCalledTimes(1);
    expect(result.usedBrowser).toBe(true);
    expect(result.data).toMatchObject({ priceCents: 4500, sizes: ['P'] });
    expect(result.data.layers.name).toBe('browser');
    expect(result.missing).toEqual([{ field: 'description', reason: 'not_found' }]);
  });

  it.each([
    ['timeout', new RenderTimeoutError()],
    ['render_failed', new Error('chromium')],
  ])('quando o navegador falha, explica com %s', async (reason, error) => {
    network = fakeNetwork({
      'loja.example.com/vitrine': {
        body: '<meta property="og:title" content="Só o nome">',
      },
    });

    const result = await extractFromUrl(url, { renderer: jest.fn().mockRejectedValue(error) });

    expect(result.missing).toContainEqual({ field: 'price', reason });
  });

  it('não chama o navegador quando os dados abertos bastam', async () => {
    network = fakeNetwork({ 'loja.example.com/vitrine': htmlRoute('jsonld-graph.html') });
    const renderer = jest.fn();

    const { missing } = await extractFromUrl(url, { renderer });

    expect(renderer).not.toHaveBeenCalled();
    expect(missing).toEqual([
      { field: 'description', reason: 'not_found' },
      { field: 'sizes', reason: 'not_found' },
    ]);
  });

  it('distingue página sem produto de site que bloqueia', async () => {
    network = fakeNetwork({
      'loja.example.com/vitrine': htmlRoute('no-data.html'),
      'loja.example.com/desafio': { body: '<title>Just a moment...</title>' },
      'loja.example.com/foto': { type: 'image/png', body: 'x' },
    });

    await expect(extractFromUrl(url, { renderer: null })).rejects.toMatchObject({
      blocked: false,
    });
    await expect(
      extractFromUrl('https://loja.example.com/desafio', { renderer: null }),
    ).rejects.toEqual(new NoProductError(true));
    await expect(
      extractFromUrl('https://loja.example.com/foto', { renderer: null }),
    ).rejects.toBeInstanceOf(NotHtmlError);
  });
});
