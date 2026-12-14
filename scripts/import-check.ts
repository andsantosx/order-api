/**
 * Roda só a extração da importação por link (sem banco e sem ImgBB) e mostra,
 * por campo e por site, qual camada preencheu.
 *
 *   npx ts-node scripts/import-check.ts <url> [<url>...]
 *
 * O navegador fica desligado; PRODUCT_IMPORT_BROWSER=true liga (só em máquina sem segredos).
 * CHROMIUM_PATH aponta para um Chromium instalado.
 * As fotos são só BAIXADAS (com o mesmo Referer e a mesma concorrência do import), sem enviar ao ImgBB.
 */
import type { Extraction } from '../src/api/services/productImport/extractFromUrl';

const FIELDS = ['name', 'price', 'description', 'images', 'sizes'] as const;

// O env do app exige todas as chaves; aqui nenhum serviço é chamado
for (const name of [
  'DB_HOST',
  'DB_NAME',
  'DB_USER',
  'DB_PASSWORD',
  'MERCADOPAGO_ACCESS_TOKEN',
  'MERCADOPAGO_PUBLIC_KEY',
  'RECAPTCHA_SECRET_KEY',
  'MAILJET_API_KEY',
  'MAILJET_API_SECRET',
  'IMGBB_API_KEY',
  'REMOVEBG_API_KEY',
]) {
  process.env[name] ||= 'import-check';
}
process.env.JWT_SECRET ||= 'import-check'.repeat(4);
process.env.MAILJET_SENDER_EMAIL ||= 'import-check@example.com';
process.env.LOG_LEVEL ||= 'error';

function describe(extraction: Extraction, field: (typeof FIELDS)[number]): string {
  const { data, missing } = extraction;
  const reason = missing.find((m) => m.field === field)?.reason;
  if (reason) {
    const notes = field === 'price' ? (data.notes ?? []) : [];
    return notes.length ? `FALTA: ${notes.join('; ')}` : `FALTA (${reason})`;
  }
  const value = {
    name: data.name?.slice(0, 40),
    price: `${data.currency ?? '?'} ${((data.priceCents ?? 0) / 100).toFixed(2)}`,
    description: `${data.description?.length ?? 0} letras`,
    images: `${data.images.length} foto(s)`,
    sizes: data.sizes.join(' '),
  }[field];
  return `${value} [${data.layers[field]}]`;
}

/** Baixa as fotos como o import faz (4 por vez, Referer da Yupoo, teto de 52 s), sem ImgBB */
async function downloadPhotos(images: string[], album: string, started: number): Promise<string> {
  if (!images.length) return '0 foto(s)';
  const { safeFetch, MAX_IMAGE_BYTES } =
    await import('../src/api/services/productImport/safeFetch');
  const { yupooPhotoRequest } = await import('../src/api/services/productImport/platforms/yupoo');
  const { imageTypeOf } = await import('../src/api/services/productImport/imageType');
  const { runPool } = await import('../src/api/services/productImport/pool');
  const cutoff = started + 52_000;
  const outcomes = await runPool(images, 4, cutoff, async (image) => {
    const request = yupooPhotoRequest(image, album);
    const response = await safeFetch(image, {
      maxBytes: MAX_IMAGE_BYTES,
      deadline: cutoff,
      accept: 'image/webp,image/png,image/jpeg,image/gif',
      ...request,
    });
    if (!imageTypeOf(response.body)) throw new Error('not an image');
    return response.body.length;
  });
  const count = (status: string) => outcomes.filter((o) => o.status === status).length;
  const done = count('done');
  const skipped = count('skipped');
  const failed = count('failed');
  return `${done}/${images.length} baixadas${failed ? `, ${failed} falharam` : ''}${skipped ? `, ${skipped} por tempo` : ''}`;
}

async function main(urls: string[]) {
  if (!urls.length) {
    process.stderr.write('Uso: npx ts-node scripts/import-check.ts <url> [<url>...]\n');
    process.exitCode = 1;
    return;
  }
  // Só depois do env acima
  const { extractFromUrl } = await import('../src/api/services/productImport/extractFromUrl');
  const { fetchTarget } = await import('../src/api/services/productImport/normalizeUrl');

  const rows: string[][] = [
    ['campo'],
    ...FIELDS.map((f) => [f]),
    ['fotos baixadas'],
    ['navegador'],
    ['tempo'],
  ];
  for (const url of urls) {
    const started = Date.now();
    let cells: string[];
    let host = url.slice(0, 40);
    try {
      host = new URL(url).hostname;
      const target = fetchTarget(url);
      const extraction = await extractFromUrl(target);
      const download = await downloadPhotos(extraction.data.images, target, started);
      cells = [
        ...FIELDS.map((field) => describe(extraction, field)),
        download,
        extraction.usedBrowser ? 'sim' : 'não',
      ];
    } catch (error) {
      const { code, blocked, name } = error as { code?: string; blocked?: boolean; name: string };
      const why = code ?? (blocked ? 'FETCH_BLOCKED' : (error as Error).message || name);
      cells = [...FIELDS.map(() => `ERRO ${why.slice(0, 40)}`), '—', '?'];
    }
    [host, ...cells, `${((Date.now() - started) / 1000).toFixed(1)} s`].forEach((cell, i) =>
      rows[i].push(cell.replace(/\|/g, '/')),
    );
  }

  const [header, ...body] = rows;
  const line = (cells: string[]) => `| ${cells.join(' | ')} |\n`;
  process.stdout.write(line(header) + line(header.map(() => '---')) + body.map(line).join(''));
}

void main(process.argv.slice(2));
