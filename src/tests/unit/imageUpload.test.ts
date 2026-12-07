import { TestDataSource } from '../test-data-source';
jest.mock('../../data-source', () => ({
  AppDataSource: TestDataSource,
}));
jest.mock('../../api/services/ImageUploadService', () => ({
  uploadToImgBB: jest.fn().mockResolvedValue({ url: 'https://example.com/a.png' }),
}));

import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../../app';
import { env } from '../../config/env';

const MB = 1024 * 1024;

const upload = (bytes: number) =>
  request(app)
    .post('/api/images/upload')
    .set(
      'Authorization',
      `Bearer ${jwt.sign({ userId: 'u', email: 'admin@example.com', isAdmin: true }, env.JWT_SECRET)}`,
    )
    .attach('image', Buffer.alloc(bytes), { filename: 'a.png', contentType: 'image/png' });

describe('POST /api/images/upload', () => {
  it('aceita imagem logo abaixo de 4 MB', async () => {
    const res = await upload(4 * MB - 1);

    expect(res.status).toBe(201);
  });

  it('acima de 4 MB responde 413 no formato da API', async () => {
    const res = await upload(4 * MB + 1);

    expect(res.status).toBe(413);
    expect(res.body).toEqual({
      status: 'error',
      message: 'Imagem muito grande. O limite é de 4 MB.',
    });
  });
});
