/**
 * Roda só a extração da importação por link (sem banco e sem ImgBB) e mostra,
 * por campo e por site, qual camada preencheu.
 *
 *   npx ts-node scripts/import-check.ts <url> [<url>...]
 *
 * O navegador fica desligado; PRODUCT_IMPORT_BROWSER=true liga (só em máquina sem segredos).
 * CHROMIUM_PATH aponta para um Chromium instalado.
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
  if (reason) return `FALTA (${reason})`;
  const value = {
    name: data.name?.slice(0, 40),
    price: `${data.currency ?? '?'} ${((data.priceCents ?? 0) / 100).toFixed(2)}`,
    description: `${data.description?.length ?? 0} letras`,
    images: `${data.images.length} foto(s)`,
    sizes: data.sizes.join(' '),
  }[field];
  return `${value} [${data.layers[field]}]`;
}

async function main(urls: string[]) {
  if (!urls.length) {
    process.stderr.write('Uso: npx ts-node scripts/import-check.ts <url> [<url>...]\n');
    process.exitCode = 1;
    return;
  }
  // Só depois do env acima
  const { extractFromUrl } = await import('../src/api/services/productImport/extractFromUrl');

  const rows: string[][] = [['campo'], ...FIELDS.map((f) => [f]), ['navegador'], ['tempo']];
  for (const url of urls) {
    const started = Date.now();
    let cells: string[];
    let host = url.slice(0, 40);
    try {
      host = new URL(url).hostname;
      const extraction = await extractFromUrl(url);
      cells = [
        ...FIELDS.map((field) => describe(extraction, field)),
        extraction.usedBrowser ? 'sim' : 'não',
      ];
    } catch (error) {
      const { code, blocked, name } = error as { code?: string; blocked?: boolean; name: string };
      const why = code ?? (blocked ? 'FETCH_BLOCKED' : (error as Error).message || name);
      cells = [...FIELDS.map(() => `ERRO ${why.slice(0, 40)}`), '?'];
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
