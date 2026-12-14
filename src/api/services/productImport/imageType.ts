const SIGNATURES: [string, (bytes: Buffer) => boolean][] = [
  ['image/jpeg', (b) => b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))],
  ['image/png', (b) => b.subarray(0, 8).equals(Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'))],
  ['image/gif', (b) => /^GIF8[79]a/.test(b.toString('latin1', 0, 6))],
  [
    'image/webp',
    (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP',
  ],
];

/**
 * Tipo da foto pela assinatura dos bytes, sem abrir o arquivo.
 * Só o que passa aqui chega ao sharp: SVG, HEIF e o resto ficam de fora.
 */
export function imageTypeOf(buffer: Buffer): string | undefined {
  return SIGNATURES.find(([, matches]) => matches(buffer))?.[0];
}
