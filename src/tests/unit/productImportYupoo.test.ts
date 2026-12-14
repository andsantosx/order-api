import { extractProduct, loadPage } from '../../api/services/productImport/extractProduct';
import { normalizeSourceUrl } from '../../api/services/productImport/normalizeUrl';
import { imageKey } from '../../api/services/productImport/merge';
import { runPool } from '../../api/services/productImport/pool';
import { yupoo, yupooPhotoRequest } from '../../api/services/productImport/platforms/yupoo';
import { fixture } from '../utils/fakeNetwork';

const SCORPIO = 'https://scorpio-reps.x.yupoo.com/albums/263912386';
const JERSEY = 'https://jerseyyupoo.x.yupoo.com/albums/73039846';
const LISA = 'https://lisa100.x.yupoo.com/albums/2829941';

const albumPage = (name: string, url = SCORPIO) => loadPage(fixture(name), url);

describe('Yupoo: leitor do álbum', () => {
  it('usa o título do álbum como nome, sem o sufixo do site', () => {
    const data = extractProduct(fixture('yupoo-scorpio.html'), SCORPIO);
    expect(data.name).toMatch(/^A⭐⭐T⭐⭐YX T-SHIRT/);
    expect(data.name).not.toMatch(/相册|Supplier Product Catalog/);
  });

  it('a descrição do álbum vira descrição', () => {
    const data = extractProduct(fixture('yupoo-jersey.html'), JERSEY);
    expect(data.description).toMatch(/^The right side of pictures have link to each album/);
    expect(data.layers.description).toBe('yupoo');
  });

  it('traz TODAS as fotos grandes, na ordem do álbum, sem repetir', () => {
    const data = extractProduct(fixture('yupoo-jersey.html'), JERSEY);
    expect(data.images).toHaveLength(52);
    expect(new Set(data.images).size).toBe(52);
    expect(data.images.every((image) => image.includes('/big.'))).toBe(true);
    expect(data.images.some((image) => /\/(medium|small|square)\./.test(image))).toBe(false);
    expect(data.images[0]).toBe('https://photo.yupoo.com/jerseyyupoo/1fc041a87e/big.png');
  });

  it('a capa (og:image em miniatura) não entra junto com as fotos do álbum', () => {
    const data = extractProduct(fixture('yupoo-lisa.html'), LISA);
    expect(data.images).toHaveLength(16);
    expect(data.images.some((image) => image.includes('medium'))).toBe(false);
    expect(data.layers.images).toBe('yupoo');
  });
});

describe('Yupoo: teto de fotos', () => {
  const album = (count: number) =>
    Array.from(
      { length: count },
      (_, i) => `<img class="image__img" data-src="https://photo.yupoo.com/loja/foto${i}/big.jpg">`,
    ).join('');

  it('importa até 60 fotos e avisa quantas ficaram de fora', () => {
    const data = extractProduct(album(65), SCORPIO);

    expect(data.images).toHaveLength(60);
    expect(data.images[59]).toContain('/foto59/');
    expect(data.notes).toContain('5 fotos do álbum ficaram de fora (limite de 60)');
  });

  it('com 60 fotos não há aviso de limite', () => {
    const data = extractProduct(album(60), SCORPIO);

    expect(data.images).toHaveLength(60);
    expect(data.notes?.join(' ')).not.toMatch(/limite/);
  });
});

describe('Yupoo: preço no começo do título', () => {
  const titled = (title: string) =>
    extractProduct(fixture('yupoo-scorpio.html').replace(/￥158[^<"]*/g, title), SCORPIO);

  it.each([
    '￥158 Camisa Retrô',
    '¥158 - Camisa Retrô',
    'CNY 158 | Camisa Retrô',
    'US$ 20: Camisa Retrô',
    '$20 / Camisa Retrô',
    '￥158-￥168 Camisa Retrô',
    'R$ 120,00 – Camisa Retrô',
  ])('tira o preço e o separador de "%s"', (title) => {
    expect(titled(title).name).toBe('Camisa Retrô');
  });

  it('o preço tirado do título continua no aviso', () => {
    expect(titled('$20 Camisa Retrô').notes).toEqual(['preço em outra moeda: $20']);
  });

  it.each(['Camisa 2026 ￥158', '158 Camisa Retrô', '￥158'])('mantém "%s"', (title) => {
    expect(titled(title).name).toBe(title);
  });
});

describe('Yupoo: preço', () => {
  it('preço em yuan não é convertido: fica faltando, com o texto achado', () => {
    const data = extractProduct(fixture('yupoo-scorpio.html'), SCORPIO);
    expect(data.priceCents).toBeUndefined();
    expect(data.notes).toEqual(['preço em outra moeda: ￥158']);
  });

  it('álbum sem preço: aviso de que o álbum não informa preço', () => {
    const data = extractProduct(fixture('yupoo-jersey.html'), JERSEY);
    expect(data.priceCents).toBeUndefined();
    expect(data.notes).toEqual(['o álbum não informa preço']);
  });

  it('preço claro em reais é lido, sem aviso', () => {
    const html = fixture('yupoo-scorpio.html').split('￥158').join('R$ 120,00');
    const data = extractProduct(html, SCORPIO);
    expect(data.priceCents).toBe(12000);
    expect(data.currency).toBe('BRL');
    expect(data.notes ?? []).toEqual([]);
  });

  it('o leitor não lê preço de outra moeda como se fosse reais', () => {
    const data = yupoo.fromHtml!(albumPage('yupoo-lisa.html', LISA));
    expect(data.priceCents).toBeUndefined();
  });
});

describe('Yupoo: link do álbum', () => {
  it('as duas formas do link dão a mesma URL normalizada', () => {
    const plain = normalizeSourceUrl(SCORPIO);
    const withParams = normalizeSourceUrl(`${SCORPIO}?uid=1&isSubCate=false&referrercate=4970118`);
    expect(withParams).toBe(plain);
    // Sem uid=1 a Yupoo responde 404
    expect(plain).toBe(`${SCORPIO}?uid=1`);
  });

  it('usa sempre https e uid=1, seja o que for que vier no link', () => {
    expect(normalizeSourceUrl(`${SCORPIO.replace('https:', 'http:')}/?uid=7#fotos`)).toBe(
      `${SCORPIO}?uid=1`,
    );
  });

  it('as fotos da mesma pasta do álbum têm a mesma chave (grande e original)', () => {
    expect(imageKey('https://photo.yupoo.com/a/abc123/big.png')).toBe(
      imageKey('https://photo.yupoo.com/a/abc123/0928f8fa.png'),
    );
  });
});

describe('Yupoo: Referer só para o host de foto', () => {
  it('manda o Referer do álbum e um User-Agent comum para photo.yupoo.com', () => {
    const request = yupooPhotoRequest(
      'https://photo.yupoo.com/scorpio-reps/3b6138d2b3/big.png',
      SCORPIO,
    );
    expect(request?.headers).toEqual({ Referer: SCORPIO });
    expect(request?.userAgent).toMatch(/Mozilla\/5\.0/);
  });

  it.each([
    ['outro host de imagem', 'https://img.example.com/foto/big.png'],
    ['host parecido', 'https://photo.yupoo.com.evil.example/big.png'],
    ['pic.yupoo.com (fora da lista)', 'https://pic.yupoo.com/loja/abc/big.png'],
  ])('não manda Referer para %s', (_, image) => {
    expect(yupooPhotoRequest(image, SCORPIO)).toBeUndefined();
  });

  it('não manda Referer quando o álbum não é da Yupoo', () => {
    expect(
      yupooPhotoRequest('https://photo.yupoo.com/a/b/big.png', 'https://loja.example.com/produto'),
    ).toBeUndefined();
  });
});

describe('pool de fotos', () => {
  it('roda no máximo N ao mesmo tempo e mantém a ordem', async () => {
    let running = 0;
    let peak = 0;
    const outcomes = await runPool([1, 2, 3, 4, 5, 6, 7, 8], 4, Date.now() + 10_000, async (n) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return n * 10;
    });
    expect(peak).toBe(4);
    expect(outcomes.map((o) => (o.status === 'done' ? o.value : o.status))).toEqual([
      10, 20, 30, 40, 50, 60, 70, 80,
    ]);
  });

  it('o que não começa até o limite vira "skipped" (não copiada por tempo)', async () => {
    const outcomes = await runPool([1, 2, 3], 1, Date.now() - 1, async (n) => n);
    expect(outcomes.map((o) => o.status)).toEqual(['skipped', 'skipped', 'skipped']);
  });

  it('erro antes do limite vira "failed"', async () => {
    const outcomes = await runPool([1], 2, Date.now() + 10_000, async () => {
      throw new Error('boom');
    });
    expect(outcomes[0].status).toBe('failed');
  });
});
