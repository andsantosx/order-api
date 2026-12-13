import sharp from 'sharp';
import { imageTypeOf } from '../../api/services/productImport/imageType';

const picture = () =>
  sharp({ create: { width: 20, height: 20, channels: 3, background: '#ffffff' } });

describe('assinatura das fotos importadas', () => {
  it.each(['jpeg', 'png', 'gif', 'webp'] as const)('aceita %s', async (format) => {
    const file = await picture().toFormat(format).toBuffer();

    expect(imageTypeOf(file)).toBe(`image/${format}`);
  });

  it.each([
    ['SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>')],
    ['SVG com cabeçalho XML', Buffer.from('<?xml version="1.0"?><svg/>')],
    ['HEIC', Buffer.from('\0\0\0\x18ftypheic\0\0\0\0mif1heic', 'latin1')],
    ['RIFF que não é WebP', Buffer.from('RIFF\0\0\0\0WAVEfmt ', 'latin1')],
    ['arquivo vazio', Buffer.alloc(0)],
  ])('recusa %s', (_caso, file) => {
    expect(imageTypeOf(file)).toBeUndefined();
  });

  it('recusa AVIF, que usa o mesmo contêiner do HEIF', async () => {
    expect(imageTypeOf(await picture().avif().toBuffer())).toBeUndefined();
  });
});
