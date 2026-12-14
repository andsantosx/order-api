import dotenv from 'dotenv';
import { z } from 'zod';

// Carrega variáveis de ambiente do arquivo .env
dotenv.config();

// Define o esquema de validação com Zod
const envSchema = z.object({
  // Banco de Dados (Exatamente como na imagem da Railway)
  DB_HOST: z.string().min(1, 'DB_HOST é obrigatório'),
  DB_NAME: z.string().min(1, 'DB_NAME é obrigatório'),
  DB_USER: z.string().min(1, 'DB_USER é obrigatório'),
  DB_PASSWORD: z.string().min(1, 'DB_PASSWORD é obrigatório'),
  DB_PORT: z
    .string()
    .transform((val) => parseInt(val, 10))
    .or(z.number())
    .default(5432),
  DB_SSL: z
    .enum(['true', 'false'])
    .default('false')
    .transform((val) => val === 'true'),
  // Tamanho do pool na Vercel (padrão: 3)
  DB_POOL_MAX: z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .optional(),

  // Segredo dos jobs disparados por HTTP (sem ele o endpoint interno responde 503)
  CRON_SECRET: z.string().min(32, 'CRON_SECRET deve ter pelo menos 32 caracteres').optional(),

  // Autenticação e Segurança
  JWT_SECRET: z.string().min(32, 'JWT_SECRET deve ter pelo menos 32 caracteres'),

  // Servidor
  PORT: z
    .string()
    .transform((val) => parseInt(val, 10))
    .or(z.number())
    .default(3000),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  // Importação de produto por link: Chromium sem tela, desligado por padrão. Ele roda sem sandbox,
  // então só pode ser ligado num ambiente isolado, sem segredos (docs/DEPLOYMENT.md)
  PRODUCT_IMPORT_BROWSER: z.enum(['true', 'false']).default('false'),
  // Chromium já instalado (desenvolvimento); vazio usa o do @sparticuz/chromium
  CHROMIUM_PATH: z.string().optional(),

  FRONTEND_URL: z.string().url().default('http://localhost:5173'),

  // Mercado Pago
  MERCADOPAGO_ACCESS_TOKEN: z.string().min(1, 'Mercado Pago Access Token é obrigatório'),
  MERCADOPAGO_PUBLIC_KEY: z.string().min(1, 'Mercado Pago Public Key é obrigatório'),
  MERCADOPAGO_WEBHOOK_SECRET: z
    .string()
    .min(1, 'Mercado Pago Webhook Secret é obrigatório')
    .default('default_secret_for_tests'),
  MERCADOPAGO_WEBHOOK_URL: z
    .string()
    .url('Mercado Pago Webhook URL inválida')
    .default('http://localhost:3000/api/payments/webhook'),

  // ReCAPTCHA (v2 Invisible)
  RECAPTCHA_SECRET_KEY: z.string().min(1, 'reCAPTCHA Secret Key é obrigatória'),

  // Rate Limiting (opcional)
  RATE_LIMIT_GENERAL_WINDOW: z
    .string()
    .datetime()
    .or(z.string().regex(/^\d+$/))
    .transform(Number)
    .optional(),
  RATE_LIMIT_GENERAL_MAX: z.string().regex(/^\d+$/).transform(Number).optional(),

  RATE_LIMIT_AUTH_WINDOW: z.string().regex(/^\d+$/).transform(Number).optional(),
  RATE_LIMIT_AUTH_MAX: z.string().regex(/^\d+$/).transform(Number).optional(),

  RATE_LIMIT_ORDER_WINDOW: z.string().regex(/^\d+$/).transform(Number).optional(),
  RATE_LIMIT_ORDER_MAX: z.string().regex(/^\d+$/).transform(Number).optional(),

  RATE_LIMIT_PAYMENT_WINDOW: z.string().regex(/^\d+$/).transform(Number).optional(),
  RATE_LIMIT_PAYMENT_MAX: z.string().regex(/^\d+$/).transform(Number).optional(),
  ORDER_EXPIRATION_HOURS: z.string().regex(/^\d+$/).transform(Number).default(24),
  ORDER_EXPIRATION_CRON: z.string().default('0 */30 * * * *'),
  CART_ABANDONMENT_HOURS: z.string().regex(/^\d+$/).transform(Number).default(2),
  CHECKOUT_ABANDONMENT_HOURS: z.string().regex(/^\d+$/).transform(Number).default(1),
  MAILJET_API_KEY: z.string().min(1, 'Mailjet API Key é obrigatória'),
  MAILJET_API_SECRET: z.string().min(1, 'Mailjet API Secret é obrigatória'),
  MAILJET_SENDER_EMAIL: z.string().email('Email do remetente Mailjet inválido'),
  MAILJET_SENDER_NAME: z.string().default('Equipe Order API'),

  // ImgBB - Hospedagem de imagens de produtos
  IMGBB_API_KEY: z.string().min(1, 'ImgBB API Key é obrigatória'),

  // Remove.bg - Remoção de fundo de imagens de produtos
  REMOVEBG_API_KEY: z.string().min(1, 'Remove.bg API Key é obrigatória'),

  // Google Analytics 4 (Measurement Protocol)
  GA_MEASUREMENT_ID: z.string().default('G-6BMSZ1L8M3'),
  GA_API_SECRET: z.string().optional(),

  // Meta Pixel & Conversions API
  META_PIXEL_ID: z.string().default('1635706724380117'),
  META_ACCESS_TOKEN: z.string().optional(),
  META_TEST_EVENT_CODE: z.string().optional(),
});

// Valida as variáveis de ambiente (Eritamente o que está no process.env)
const _env = envSchema.safeParse(process.env);

if (!_env.success) {
  // eslint-disable-next-line no-console -- o logger depende deste arquivo
  console.error(
    '❌ Erro na validação do arquivo .env:',
    JSON.stringify(_env.error.format(), null, 2),
  );
  throw new Error('Variáveis de ambiente inválidas');
}

export const env = _env.data;

/**
 * Helpers
 */
export const isProduction = (): boolean => env.NODE_ENV === 'production';
export const isDevelopment = (): boolean => env.NODE_ENV === 'development';
export const isTest = (): boolean => env.NODE_ENV === 'test';
export const isServerless = (): boolean => process.env.VERCEL === '1';
