import sharp from 'sharp';
import { inject, injectable } from 'tsyringe';
import { log } from '../../config/logger';
import { AppDataSource } from '../../data-source';
import { HTTP_STATUS } from '../../constants';
import { Size } from '../entities/Size';
import { AppError } from '../middlewares/errorHandler';
import { uploadToImgBB } from './ImageUploadService';
import { ProductService } from './ProductService';
import {
  Extraction,
  extractFromUrl,
  FETCH_TOTAL_MS,
  NoProductError,
  NotHtmlError,
} from './productImport/extractFromUrl';
import { imageTypeOf } from './productImport/imageType';
import { normalizeSourceUrl } from './productImport/normalizeUrl';
import { FetchError, MAX_IMAGE_BYTES, parseSafeUrl, safeFetch } from './productImport/safeFetch';
import { MissingEntry } from './productImport/types';

/** A função da Vercel encerra em 60 s: as fotos precisam terminar antes */
const UPLOAD_LIMIT_MS = 52_000;
const MAX_PIXELS = 40_000_000;
const MIN_SIDE = 100;

export type ImportErrorCode =
  | 'INVALID_URL'
  | 'BLOCKED_ADDRESS'
  | 'FETCH_FAILED'
  | 'FETCH_BLOCKED'
  | 'TIMEOUT'
  | 'TOO_LARGE'
  | 'NOT_HTML'
  | 'NO_PRODUCT_DATA';

const MESSAGES: Record<ImportErrorCode, string> = {
  INVALID_URL:
    'Link inválido. Use o endereço completo da página do produto (http ou https) ou cadastre à mão.',
  BLOCKED_ADDRESS: 'Este endereço não é permitido. Use o link público da loja ou cadastre à mão.',
  FETCH_FAILED: 'Não foi possível ler a página. Confira o link ou cadastre o produto à mão.',
  FETCH_BLOCKED: 'O site bloqueou a leitura automática. Cadastre o produto à mão.',
  TIMEOUT: 'O site demorou demais para responder. Tente de novo ou cadastre à mão.',
  TOO_LARGE: 'A página é grande demais para importar. Cadastre o produto à mão.',
  NOT_HTML: 'O link não é uma página de produto. Use o link da página ou cadastre à mão.',
  NO_PRODUCT_DATA: 'Não achamos os dados do produto nesta página. Cadastre à mão.',
};

function importError(code: ImportErrorCode): AppError {
  return new AppError(MESSAGES[code], HTTP_STATUS.UNPROCESSABLE_ENTITY, true, code);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return 'inválido';
  }
}

async function toUploadable(buffer: Buffer): Promise<{ buffer: Buffer; mimetype: string }> {
  // A assinatura vem antes de qualquer leitura do sharp
  const mimetype = imageTypeOf(buffer);
  if (!mimetype) throw new Error('unsupported image');
  const { width = 0, height = 0 } = await sharp(buffer).metadata();
  if (width * height > MAX_PIXELS || width < MIN_SIDE || height < MIN_SIDE) {
    throw new Error('unusable image');
  }
  return { buffer, mimetype };
}

/** Copia uma foto para o ImgBB da loja, sem remove.bg (é pago) */
async function copyImage(url: string, fileName: string, deadline: number): Promise<string> {
  const response = await safeFetch(url, {
    maxBytes: MAX_IMAGE_BYTES,
    deadline,
    accept: 'image/webp,image/png,image/jpeg,image/gif',
  });
  const { buffer, mimetype } = await toUploadable(response.body);
  const uploaded = await uploadToImgBB(buffer, mimetype, fileName, { removeBackground: false });
  return uploaded.url;
}

async function copyImages(urls: string[], started: number): Promise<string[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeUp = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('upload deadline')),
      started + UPLOAD_LIMIT_MS - Date.now(),
    );
  });
  timeUp.catch(() => undefined);

  const results = await Promise.allSettled(
    urls.map((url, index) =>
      Promise.race([
        copyImage(url, `importado-${started}-${index + 1}.jpg`, started + FETCH_TOTAL_MS),
        timeUp,
      ]),
    ),
  );
  clearTimeout(timer);
  return results
    .filter((r): r is PromiseFulfilledResult<string> => r.status === 'fulfilled')
    .map((r) => r.value);
}

function buildWarnings(
  { data, usedBrowser }: Extraction,
  unknownSizes: string[],
  failedImages: number,
): string[] {
  const warnings: string[] = [];
  if (data.priceCents && data.currency && data.currency.toUpperCase() !== 'BRL') {
    warnings.push(
      `O preço veio em ${data.currency.toUpperCase().slice(0, 3)}; converta para reais antes de publicar.`,
    );
  }
  if (data.layers.price === 'embedded' || data.layers.price === 'browser') {
    warnings.push('O preço foi lido do conteúdo da página; confira antes de publicar.');
  }
  const variantPrices = new Set(data.variants.map((v) => v.priceCents).filter(Boolean));
  if (data.priceVaries || variantPrices.size > 1) {
    warnings.push('As variações têm preços diferentes; confira o preço do produto.');
  }
  const colors = [...new Set(data.variants.map((v) => v.color).filter(Boolean))];
  if (colors.length) {
    warnings.push(
      `Cores na origem (a loja não separa por cor): ${colors.slice(0, 12).join(', ')}.`,
    );
  }
  if (unknownSizes.length) {
    warnings.push(`Tamanhos que a loja não tem cadastrados: ${unknownSizes.join(', ')}.`);
  }
  if (failedImages) warnings.push(`${failedImages} foto(s) não puderam ser copiadas.`);
  if (usedBrowser) warnings.push('A página precisou do navegador para ser lida.');
  return warnings;
}

@injectable()
export class ProductImportService {
  constructor(@inject(ProductService) private productService: ProductService) {}

  /**
   * Importa o produto de um link e cria o rascunho (fora da loja)
   * @throws {AppError} 409 DUPLICATE_SOURCE, ou 422 com um `ImportErrorCode`
   */
  async importFromUrl(rawUrl: string) {
    const link = rawUrl.trim();
    const host = hostOf(link);
    try {
      return await this.run(link);
    } catch (error) {
      if (error instanceof AppError) throw error;
      const code = this.codeFor(error);
      // Só o host: o link inteiro pode levar parâmetros que identificam alguém
      log.warn('Importação de produto falhou', {
        host,
        code,
        error: (error as Error).name,
        // Sem a mensagem, que pode repetir o link
        stack:
          code === 'FETCH_FAILED' && !(error instanceof FetchError)
            ? (error as Error).stack?.split('\n').slice(1, 6).join('\n')
            : undefined,
      });
      throw importError(code);
    }
  }

  private codeFor(error: unknown): ImportErrorCode {
    if (error instanceof FetchError) return error.code;
    if (error instanceof NotHtmlError) return 'NOT_HTML';
    if (error instanceof NoProductError) {
      return error.blocked ? 'FETCH_BLOCKED' : 'NO_PRODUCT_DATA';
    }
    return 'FETCH_FAILED';
  }

  private async run(link: string) {
    parseSafeUrl(link);
    const sourceUrl = normalizeSourceUrl(link);
    await this.productService.assertNewSource(sourceUrl);

    const started = Date.now();
    const extraction = await extractFromUrl(link, { deadline: started + FETCH_TOTAL_MS });
    const { data } = extraction;

    const { sizeIds, unknownSizes } = await this.matchSizes(data.sizes);
    const images = await copyImages(data.images, started);

    const product = await this.productService.createDraft({
      name: data.name!,
      priceCents: data.priceCents ?? 0,
      description: data.description,
      currency: 'BRL',
      sizeIds,
      images,
      sourceUrl,
    });

    const missing: MissingEntry[] = extraction.missing.filter((m) => m.field !== 'sizes');
    // O nome era só HTML e ficou vazio depois de limpo: o admin preenche
    if (!product.name) missing.unshift({ field: 'name', reason: 'not_found' });
    if (!sizeIds.length) {
      missing.push(
        extraction.missing.find((m) => m.field === 'sizes') ?? {
          field: 'sizes',
          reason: 'not_found',
        },
      );
    }
    if (data.images.length && !images.length) {
      missing.push({ field: 'images', reason: 'image_download_failed' });
    }

    return {
      product,
      warnings: buildWarnings(extraction, unknownSizes, data.images.length - images.length),
      missing,
    };
  }

  /** Casa com os tamanhos que já existem; não cria tamanho novo */
  private async matchSizes(names: string[]) {
    const sizes = names.length ? await AppDataSource.getRepository(Size).find() : [];
    const byName = new Map(sizes.map((s) => [s.name.toLowerCase(), s.id]));
    const sizeIds = new Set<number>();
    const unknownSizes: string[] = [];
    for (const name of names) {
      const id = byName.get(name.toLowerCase());
      if (id) sizeIds.add(id);
      else unknownSizes.push(name);
    }
    return { sizeIds: [...sizeIds], unknownSizes };
  }
}
