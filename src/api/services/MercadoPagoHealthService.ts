import { env } from '../../config/env';
import { log } from '../../config/logger';

const PING_URL = 'https://api.mercadopago.com/v1/payment_methods';
const TIMEOUT_MS = 3000;
const CACHE_MS = 60_000;

export interface MercadoPagoHealth {
  status: 'ok' | 'error';
  responseTime: string;
}

let cached: { expiresAt: number; result: Promise<MercadoPagoHealth> } | null = null;

const ping = async (): Promise<MercadoPagoHealth> => {
  const start = Date.now();
  try {
    const response = await fetch(PING_URL, {
      headers: { Authorization: `Bearer ${env.MERCADOPAGO_ACCESS_TOKEN}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // O corpo não interessa; descartar libera a conexão
    await response.body?.cancel();

    // 429 é limite de chamadas: o serviço está no ar e a chave não foi recusada
    const ok = response.ok || response.status === 429;
    if (!ok) log.warn('Mercado Pago health check failed', { status: response.status });

    return { status: ok ? 'ok' : 'error', responseTime: `${Date.now() - start}ms` };
  } catch (error) {
    // Só o nome do erro: a mensagem pode repetir o header com o token
    log.warn('Mercado Pago health check failed', { reason: (error as Error).name });
    return { status: 'error', responseTime: '0ms' };
  }
};

/**
 * Confere se o Mercado Pago responde e aceita a chave, sem criar cobrança.
 * O /health é público, então o resultado (inclusive o de erro) fica guardado por 60 s.
 */
export const checkMercadoPago = (): Promise<MercadoPagoHealth> => {
  if (!cached || Date.now() >= cached.expiresAt) {
    cached = { expiresAt: Date.now() + CACHE_MS, result: ping() };
  }
  return cached.result;
};
