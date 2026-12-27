import { env } from '../../config/env';
import { log } from '../../config/logger';
import { AppError } from '../middlewares/errorHandler';
import { HTTP_STATUS } from '../../constants';
import sharp from 'sharp';

const IMGBB_UPLOAD_URL = 'https://api.imgbb.com/1/upload';
const REMOVE_BG_URL = 'https://api.remove.bg/v1.0/removebg';

// Tipos de arquivo permitidos (MIME types)
const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif'];

// Limite de tamanho original: 12MB (limite do remove.bg)
const MAX_SIZE_BYTES = 12 * 1024 * 1024;

export interface ImgBBUploadResult {
  url: string;
  displayUrl: string;
  deleteUrl: string;
  size: number;
  width: number;
  height: number;
  backgroundRemoved: boolean;
  /** Cópia da foto antes de o conteúdo mudar (fundo removido); sem ela não há como voltar */
  originalUrl?: string;
}

const REMOVE_BG_FAILED = 'remove.bg falhou; a foto sobe sem remover o fundo';

/**
 * Remove o fundo da imagem usando a API do remove.bg.
 * Devolve null em qualquer falha, para o upload seguir com a foto original.
 */
async function removeBackground(buffer: Buffer): Promise<Buffer | null> {
  log.info('Iniciando remoção de fundo com remove.bg', {
    size: `${(buffer.length / 1024 / 1024).toFixed(2)}MB`,
  });

  try {
    const response = await fetch(REMOVE_BG_URL, {
      method: 'POST',
      headers: {
        'X-Api-Key': env.REMOVEBG_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        image_file_b64: buffer.toString('base64'),
        size: 'auto',
      }),
      signal: AbortSignal.timeout(45_000), // Aumentado para 45s para imagens pesadas
    });

    if (!response.ok) {
      const errorData = (await response.json().catch(() => ({}))) as {
        errors?: { code?: string }[];
      };
      log.warn(REMOVE_BG_FAILED, { status: response.status, code: errorData.errors?.[0]?.code });
      return null;
    }

    const arrayBuffer = await response.arrayBuffer();
    log.info('Remoção de fundo concluída com sucesso');
    return Buffer.from(arrayBuffer);
  } catch (error) {
    // Só o nome: a mensagem de um erro de cabeçalho inclui a chave
    log.warn(REMOVE_BG_FAILED, { error: (error as Error).name });
    return null;
  }
}

/** Lado do quadrado branco em que toda foto de produto é entregue */
export const PHOTO_CANVAS_SIZE = 1200;

/**
 * Prepara a foto que não teve o fundo removido: quadrado 1200x1200 de fundo branco, a foto inteira
 * (sem cortar nem distorcer) centralizada. O fundo da própria foto não muda.
 */
export async function fitOnWhiteSquare(buffer: Buffer): Promise<Buffer> {
  try {
    return await sharp(buffer)
      .rotate() // orientação EXIF
      .flatten({ background: '#ffffff' }) // JPEG não tem transparência; sem isto vira preto
      .resize({
        width: PHOTO_CANVAS_SIZE,
        height: PHOTO_CANVAS_SIZE,
        fit: 'contain',
        background: '#ffffff',
        kernel: sharp.kernel.lanczos3,
      })
      .jpeg({ quality: 92 })
      .toBuffer();
  } catch {
    throw new AppError(
      'Não foi possível ler a imagem. Envie outro arquivo.',
      HTTP_STATUS.BAD_REQUEST,
    );
  }
}

async function processImageWithWhiteBackground(inputBuffer: Buffer): Promise<Buffer> {
  // Canvas gigante em 1200x1200 (HD) para ter muito mais pixels e qualidade visual
  const canvasSize = PHOTO_CANVAS_SIZE;

  // Voltamos para a SUA proporção original: A blusa ocupa exatamente 71% do quadro (852px)
  // Isso garante que a quantidade de fundo branco seja MILIMETRICAMENTE igual ao resto da loja
  const targetSize = Math.round(canvasSize * 0.71);

  // 1. Remove as bordas transparentes extras que o remove.bg costuma deixar
  // Isso garante que o cálculo de escala seja baseado APENAS na peça de roupa,
  // resolvendo o problema de peças que pareciam menores que as outras.
  const { data: trimmedBuffer, info: trimmedInfo } = await sharp(inputBuffer)
    .trim()
    .toBuffer({ resolveWithObject: true });

  // Calcula a escala para a peça ocupar o targetSize (852px) em sua maior dimensão
  const scale = Math.min(targetSize / trimmedInfo.width, targetSize / trimmedInfo.height);

  const newWidth = Math.round(trimmedInfo.width * scale);
  const newHeight = Math.round(trimmedInfo.height * scale);

  // Redimensiona usando o algoritmo de altíssima qualidade
  const resized = await sharp(trimmedBuffer)
    .resize(newWidth, newHeight, {
      kernel: sharp.kernel.lanczos3,
    })
    .toBuffer();

  const finalImage = await sharp({
    create: {
      width: canvasSize,
      height: canvasSize,
      channels: 3,
      background: '#ffffff',
    },
  })
    .composite([
      {
        input: resized,
        top: Math.round((canvasSize - newHeight) / 2),
        left: Math.round((canvasSize - newWidth) / 2),
      },
    ])
    .jpeg({ quality: 100 }) // Mantém a qualidade máxima absoluta
    .toBuffer();

  log.info('Processamento da imagem concluído com normalização de bordas');
  return finalImage;
}

interface ImgBBData {
  url: string;
  display_url: string;
  delete_url: string;
  size: number;
  width: number;
  height: number;
}

/** Hospeda a foto no ImgBB e devolve os dados do arquivo */
async function hostOnImgBB(image: Buffer, originalname: string): Promise<ImgBBData> {
  // Converte para base64 para envio ao ImgBB
  const base64Image = image.toString('base64');

  const params = new URLSearchParams();
  params.append('key', env.IMGBB_API_KEY);
  params.append('image', base64Image);
  params.append('name', originalname.replace(/\.[^/.]+$/, '')); // Nome sem extensão

  log.info('Iniciando upload de imagem processada para ImgBB');

  const response = await fetch(IMGBB_UPLOAD_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
    signal: AbortSignal.timeout(30_000), // 30s timeout
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => 'Erro desconhecido');
    log.error('ImgBB retornou erro HTTP', { status: response.status, body: errorText });
    throw new AppError(
      'Falha ao hospedar imagem processada. Tente novamente.',
      HTTP_STATUS.BAD_GATEWAY,
    );
  }

  const data = (await response.json()) as {
    success: boolean;
    error?: { message: string };
    data?: {
      url: string;
      display_url: string;
      delete_url: string;
      size: number;
      width: number;
      height: number;
    };
  };

  if (!data.success || !data.data) {
    log.error('ImgBB retornou sucesso=false', { error: data.error });
    throw new AppError(
      data.error?.message ?? 'Erro ao processar imagem no ImgBB.',
      HTTP_STATUS.BAD_GATEWAY,
    );
  }

  log.info('Upload de imagem concluído com sucesso', { sizeBytes: data.data.size });

  return data.data;
}

/**
 * Fluxo completo de upload:
 * 1. Remove background (remove.bg), salvo com `removeBackground: false`
 * 2. Processa com Sharp (1200x1200, fundo branco; se a remoção falhar, mantém o fundo)
 * 3. Envia para ImgBB
 */
export async function uploadToImgBB(
  buffer: Buffer,
  mimetype: string,
  originalname: string,
  options: { removeBackground?: boolean } = {},
): Promise<ImgBBUploadResult> {
  // Validação de tipo de arquivo
  if (!ALLOWED_MIME_TYPES.includes(mimetype)) {
    throw new AppError(
      `Tipo de arquivo não permitido: ${mimetype}. Use JPEG, PNG, WEBP ou GIF.`,
      HTTP_STATUS.BAD_REQUEST,
    );
  }

  // Validação de tamanho (12MB limite do remove.bg)
  if (buffer.length > MAX_SIZE_BYTES) {
    throw new AppError(
      `Arquivo muito grande (${(buffer.length / 1024 / 1024).toFixed(1)}MB). Limite do remove.bg: 12MB.`,
      HTTP_STATUS.BAD_REQUEST,
    );
  }

  // 1. Remove o fundo (o remove.bg cobra por foto: a importação por link não usa)
  const noBgBuffer = options.removeBackground === false ? null : await removeBackground(buffer);

  // 2. Padroniza a imagem
  const contentChanged = noBgBuffer !== null;
  const finalBuffer = noBgBuffer
    ? await processImageWithWhiteBackground(noBgBuffer)
    : await fitOnWhiteSquare(buffer);

  // 3. Envia a foto pronta
  const data = await hostOnImgBB(finalBuffer, originalname);

  // 4. Mudou o conteúdo da foto: guarda a original (mesmo ImgBB) para poder voltar.
  // Falha aqui não derruba o upload da foto pronta.
  let originalUrl: string | undefined;
  if (contentChanged) {
    originalUrl = await hostOnImgBB(buffer, `${originalname.replace(/\.[^/.]+$/, '')}-original`)
      .then((original) => original.url)
      .catch((error) => {
        log.warn('Cópia da foto original não foi guardada', { error: (error as Error).name });
        return undefined;
      });
  }

  return {
    url: data.url,
    displayUrl: data.display_url,
    deleteUrl: data.delete_url,
    size: data.size,
    width: data.width,
    height: data.height,
    backgroundRemoved: noBgBuffer !== null,
    originalUrl,
  };
}
