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
let fetchSpy: jest.SpyInstance;

function mockServices(removeBg: () => Promise<Response>, imgbb: () => Response = imgbbOk) {
  fetchSpy.mockImplementation((async (url, init) => {
    if (String(url).includes('remove.bg')) return removeBg();
    if (String(url).includes('imgbb')) {
      const image = new URLSearchParams(String(init?.body)).get('image') as string;
      sentToImgBB = Buffer.from(image, 'base64');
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

const firstPixel = async () => {
  const data = await sharp(sentToImgBB as Buffer)
    .raw()
    .toBuffer();
  return [data[0], data[1], data[2]];
};

describe('POST /api/images/upload quando o remove.bg falha', () => {
  beforeEach(() => {
    sentToImgBB = undefined;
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
    });
    // Sem moldura branca e sem ampliar: mesmo tamanho e mesma cor da borda
    expect(await sentMetadata()).toMatchObject({ format: 'jpeg', width: 300, height: 200 });
    const [r, g, b] = await firstPixel();
    expect(r).toBeGreaterThan(180);
    expect(g).toBeLessThan(20);
    expect(b).toBeLessThan(20);
  });

  it('reduz foto grande para caber em 1200x1200', async () => {
    mockServices(async () => apiSunset());

    await upload(await solid(2400, 1200).jpeg().toBuffer());

    expect(await sentMetadata()).toMatchObject({ width: 1200, height: 600 });
  });

  it('respeita a orientação EXIF', async () => {
    mockServices(async () => apiSunset());
    const rotated = await solid(300, 200).jpeg().withMetadata({ orientation: 6 }).toBuffer();

    await upload(rotated);

    expect(await sentMetadata()).toMatchObject({ width: 200, height: 300 });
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
