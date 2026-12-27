/* global Response, DOMException */
import { TestDataSource } from '../test-data-source';
jest.mock('../../data-source', () => ({
  AppDataSource: TestDataSource,
}));

import request from 'supertest';
import jwt from 'jsonwebtoken';
import sharp from 'sharp';
import app from '../../app';
import { env } from '../../config/env';
import { log } from '../../config/logger';

type Fetch = typeof fetch;

const imgbbOk = () =>
  Response.json({
    success: true,
    data: {
      url: 'https://i.ibb.co/x/a.jpg',
      display_url: 'https://i.ibb.co/x/a.jpg',
      delete_url: 'https://ibb.co/x/delete',
      size: 123,
      width: 10,
      height: 10,
    },
  });

const apiSunset = () =>
  Response.json({ errors: [{ title: 'API Sunset', code: 'api_sunset' }] }, { status: 403 });

let sentToImgBB: Buffer | undefined;
let allSent: Buffer[] = [];
let fetchSpy: jest.SpyInstance;

function mockServices(removeBg: () => Promise<Response>, imgbb: () => Response = imgbbOk) {
  fetchSpy.mockImplementation((async (url, init) => {
    if (String(url).includes('remove.bg')) return removeBg();
    if (String(url).includes('imgbb')) {
      const image = new URLSearchParams(String(init?.body)).get('image') as string;
      const sent = Buffer.from(image, 'base64');
      sentToImgBB ??= sent;
      allSent.push(sent);
      return imgbb();
    }
    throw new Error(`fetch inesperado: ${String(url)}`);
  }) as Fetch);
}

const solid = (width: number, height: number, background = '#c00000') =>
  sharp({ create: { width, height, channels: 3, background } });

const upload = (file: Buffer, contentType = 'image/jpeg') =>
  request(app)
    .post('/api/images/upload')
    .set(
      'Authorization',
      `Bearer ${jwt.sign({ userId: 'u', email: 'admin@example.com', isAdmin: true }, env.JWT_SECRET)}`,
    )
    .attach('image', file, { filename: 'a.jpg', contentType });

const sentMetadata = () => sharp(sentToImgBB as Buffer).metadata();

const pixel = async (image: Buffer, x: number, y: number) => {
  const { data, info } = await sharp(image).raw().toBuffer({ resolveWithObject: true });
  const at = (y * info.width + x) * info.channels;
  return [data[at], data[at + 1], data[at + 2]];
};

const firstPixel = () => pixel(sentToImgBB as Buffer, 0, 0);

/** Caixa (x/y mínimos e máximos) dos pixels que não são brancos */
const contentBox = async (image: Buffer) => {
  const { data, info } = await sharp(image).raw().toBuffer({ resolveWithObject: true });
  let [minX, minY, maxX, maxY] = [info.width, info.height, -1, -1];
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const at = (y * info.width + x) * info.channels;
      if (data[at] < 235 || data[at + 1] < 235 || data[at + 2] < 235) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
  }
  return { width: maxX - minX + 1, height: maxY - minY + 1 };
};

describe('POST /api/images/upload quando o remove.bg falha', () => {
  beforeEach(() => {
    sentToImgBB = undefined;
    allSent = [];
    fetchSpy = jest.spyOn(globalThis, 'fetch');
  });

  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['403 api_sunset', async () => apiSunset()],
    [
      '402 sem créditos',
      async () => Response.json({ errors: [{ title: 'Insufficient credits' }] }, { status: 402 }),
    ],
    ['500 sem corpo JSON', async () => new Response('<html>', { status: 500 })],
    ['timeout', () => Promise.reject(new DOMException('timeout', 'TimeoutError'))],
    ['erro de rede', () => Promise.reject(new TypeError('fetch failed'))],
  ])('sobe a foto com o fundo original: %s', async (_caso, removeBg) => {
    mockServices(removeBg);

    const res = await upload(await solid(300, 200).jpeg().toBuffer());

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      success: true,
      url: 'https://i.ibb.co/x/a.jpg',
      displayUrl: 'https://i.ibb.co/x/a.jpg',
      width: 10,
      height: 10,
      sizeBytes: 123,
      backgroundRemoved: false,
      originalUrl: null,
    });
    // Quadrado 1200x1200 com a foto inteira no centro e o fundo da própria foto preservado
    expect(await sentMetadata()).toMatchObject({ format: 'jpeg', width: 1200, height: 1200 });
    const [r, g, b] = await pixel(sentToImgBB as Buffer, 600, 600);
    expect(r).toBeGreaterThan(180);
    expect(g).toBeLessThan(20);
    expect(b).toBeLessThan(20);
    // Só uma foto sobe: a original só é guardada quando o conteúdo muda
    expect(allSent).toHaveLength(1);
  });

  it.each([
    ['paisagem', 2400, 1200],
    ['retrato', 600, 1500],
    ['pequena', 300, 200],
    ['quadrada', 800, 800],
  ])('foto %s sai em 1200x1200, canto branco e proporção preservada', async (_nome, w, h) => {
    mockServices(async () => apiSunset());

    await upload(await solid(w, h).jpeg().toBuffer());

    expect(await sentMetadata()).toMatchObject({ width: 1200, height: 1200 });
    // Foto quadrada ocupa o quadrado todo; as demais deixam os cantos brancos
    if (w !== h) {
      expect(await firstPixel()).toEqual([255, 255, 255]);
      expect(await pixel(sentToImgBB as Buffer, 1199, 1199)).toEqual([255, 255, 255]);
    }
    // Foto inteira (sem corte) e sem distorção: o lado maior ocupa os 1200 e a proporção se mantém
    const box = await contentBox(sentToImgBB as Buffer);
    expect(Math.max(box.width, box.height)).toBeGreaterThanOrEqual(1198);
    expect(box.width / box.height).toBeCloseTo(w / h, 1);
  });

  it('PNG transparente com formato retrato também sai quadrado e branco', async () => {
    mockServices(async () => apiSunset());
    const png = await sharp({
      create: {
        width: 400,
        height: 800,
        channels: 4,
        background: { r: 0, g: 0, b: 200, alpha: 0.5 },
      },
    })
      .png()
      .toBuffer();

    await upload(png, 'image/png');

    expect(await sentMetadata()).toMatchObject({ width: 1200, height: 1200 });
    expect(await firstPixel()).toEqual([255, 255, 255]);
  });

  it('respeita a orientação EXIF', async () => {
    mockServices(async () => apiSunset());
    const rotated = await solid(300, 200).jpeg().withMetadata({ orientation: 6 }).toBuffer();

    await upload(rotated);

    const box = await contentBox(sentToImgBB as Buffer);
    expect(await sentMetadata()).toMatchObject({ width: 1200, height: 1200 });
    expect(box.height).toBeGreaterThan(box.width);
  });

  it('pinta de branco o que era transparente, em vez de preto', async () => {
    mockServices(async () => apiSunset());
    const transparent = await sharp({
      create: { width: 50, height: 50, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();

    await upload(transparent, 'image/png');

    expect(await firstPixel()).toEqual([255, 255, 255]);
  });

  it('arquivo que não é imagem responde 400 e não vai ao ImgBB', async () => {
    mockServices(async () =>
      Response.json({ errors: [{ title: 'Invalid file', code: 'invalid' }] }, { status: 400 }),
    );

    const res = await upload(Buffer.from('isto não é uma imagem'));

    expect(res.status).toBe(400);
    expect(sentToImgBB).toBeUndefined();
  });

  it('avisa no log com status e code, sem chave, imagem ou corpo da resposta', async () => {
    const warn = jest.spyOn(log, 'warn');
    mockServices(async () => apiSunset());
    const file = await solid(30, 30).jpeg().toBuffer();

    await upload(file);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('remove.bg'), {
      status: 403,
      code: 'api_sunset',
    });
  });

  it('não loga a mensagem do erro de rede, que pode carregar a chave', async () => {
    const warn = jest.spyOn(log, 'warn');
    mockServices(() => Promise.reject(new TypeError(`header inválido: ${env.REMOVEBG_API_KEY}`)));

    await upload(await solid(30, 30).jpeg().toBuffer());

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('remove.bg'), {
      error: 'TypeError',
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(env.REMOVEBG_API_KEY);
  });

  it('com remove.bg 200 aplica a moldura branca e marca backgroundRemoved', async () => {
    const cutout = await sharp({
      create: {
        width: 100,
        height: 100,
        channels: 4,
        background: { r: 200, g: 0, b: 0, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
    mockServices(async () => new Response(new Uint8Array(cutout)));

    const res = await upload(await solid(300, 200).jpeg().toBuffer());

    expect(res.status).toBe(201);
    expect(res.body.backgroundRemoved).toBe(true);
    expect(await sentMetadata()).toMatchObject({ width: 1200, height: 1200 });
    expect(await firstPixel()).toEqual([255, 255, 255]);
    // Conteúdo alterado: a foto original também vai para o ImgBB e o link volta na resposta
    expect(allSent).toHaveLength(2);
    expect(res.body.originalUrl).toBe('https://i.ibb.co/x/a.jpg');
    expect((await sharp(allSent[1]).metadata()).width).toBe(300);
  });

  it('se a cópia da original falhar, a foto pronta continua subindo', async () => {
    const cutout = await sharp({
      create: {
        width: 100,
        height: 100,
        channels: 4,
        background: { r: 200, g: 0, b: 0, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
    let uploads = 0;
    mockServices(
      async () => new Response(new Uint8Array(cutout)),
      () => {
        uploads += 1;
        return uploads === 1 ? imgbbOk() : new Response('erro', { status: 500 });
      },
    );

    const res = await upload(await solid(300, 200).jpeg().toBuffer());

    expect(res.status).toBe(201);
    expect(res.body.backgroundRemoved).toBe(true);
    expect(res.body.originalUrl).toBeNull();
  });

  it('falha do ImgBB continua 502', async () => {
    mockServices(
      async () => apiSunset(),
      () => new Response('erro', { status: 500 }),
    );

    const res = await upload(await solid(30, 30).jpeg().toBuffer());

    expect(res.status).toBe(502);
  });
});
