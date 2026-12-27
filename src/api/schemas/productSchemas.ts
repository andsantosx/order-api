import { z } from 'zod';
import { PRODUCT_STATUS, VALIDATION } from '../../constants';
import { imageUrlSchema } from '../../utils/validators';
import { COLOR_MAX_LENGTH, COLORS_MAX_PER_PRODUCT, normalizeColors } from '../../utils/colors';

/** Apara, descarta vazio e repetido (sem diferenciar maiúscula); até 12 cores de 1 a 30 caracteres */
/** Foto do produto: só a URL, ou a URL com a cópia original (guardada quando o fundo foi removido) */
const imageInputSchema = z.union([
  imageUrlSchema,
  z.object({ url: imageUrlSchema, originalUrl: imageUrlSchema.nullish() }),
]);

const colorsSchema = z
  .array(
    z.string().max(COLOR_MAX_LENGTH, `Cada cor deve ter no máximo ${COLOR_MAX_LENGTH} caracteres`),
  )
  .transform(normalizeColors)
  .pipe(
    z
      .array(z.string())
      .max(COLORS_MAX_PER_PRODUCT, `Informe no máximo ${COLORS_MAX_PER_PRODUCT} cores`),
  );

const statusSchema = z.enum([PRODUCT_STATUS.DRAFT, PRODUCT_STATUS.PUBLISHED]);

export const importProductSchema = z.object({
  body: z.object({ url: z.string().min(1, 'Informe o link do produto') }),
});

export const createProductSchema = z.object({
  body: z
    .object({
      name: z
        .string()
        .min(VALIDATION.PRODUCT_NAME_MIN_LENGTH, 'Nome é obrigatório')
        .max(
          VALIDATION.PRODUCT_NAME_MAX_LENGTH,
          `Nome deve ter no máximo ${VALIDATION.PRODUCT_NAME_MAX_LENGTH} caracteres`,
        ),
      price_cents: z
        .preprocess((val) => {
          if (typeof val === 'string') {
            // Remove currency symbols, spaces, and replace comma with dot
            const clean = val.replace(/[R$\s]/g, '').replace(',', '.');
            const parsed = parseFloat(clean);
            return isNaN(parsed) ? undefined : Math.round(parsed * 100);
          }
          return val;
        }, z.number().int().positive('Preço deve ser um número positivo'))
        .optional(),
      priceCents: z
        .preprocess((val) => {
          if (typeof val === 'string') {
            const clean = val.replace(/[R$\s]/g, '').replace(',', '.');
            const parsed = parseFloat(clean);
            return isNaN(parsed) ? undefined : Math.round(parsed * 100);
          }
          return val;
        }, z.number().int().positive('Preço deve ser um número positivo'))
        .optional(),
      description: z
        .string()
        .max(
          VALIDATION.PRODUCT_DESCRIPTION_MAX_LENGTH,
          `Descrição deve ter no máximo ${VALIDATION.PRODUCT_DESCRIPTION_MAX_LENGTH} caracteres`,
        )
        .optional(),
      currency: z.string().length(3, 'Moeda deve ter 3 caracteres (ex: BRL)'),
      categoryId: z.number().int().positive('ID da categoria inválido'),
      brandId: z.number().int().positive('ID da marca inválido').optional(),
      sizeIds: z
        .array(z.number().int().positive())
        .min(1, 'Produto deve ter pelo menos um tamanho'),
      images: z.array(imageInputSchema).min(1, 'Pelo menos uma imagem é obrigatória').optional(),
      isFeatured: z.boolean().optional(),
      isCustomizable: z.boolean().optional(),
      colors: colorsSchema.optional(),
      status: statusSchema.optional(),
      sourceUrl: z
        .string()
        .max(2048)
        .regex(/^https?:\/\/\S+$/i, 'Link de origem inválido')
        .optional(),
    })
    .refine((data) => data.price_cents !== undefined || data.priceCents !== undefined, {
      message: 'Preço é obrigatório (price_cents ou priceCents)',
      path: ['price_cents'],
    }),
});

export const updateProductSchema = z.object({
  body: z.object({
    name: z.string().min(1).max(VALIDATION.PRODUCT_NAME_MAX_LENGTH).optional(),
    description: z.string().max(VALIDATION.PRODUCT_DESCRIPTION_MAX_LENGTH).optional(),
    price_cents: z
      .preprocess((val) => {
        if (typeof val === 'string') {
          const clean = val.replace(/[R$\s]/g, '').replace(',', '.');
          const parsed = parseFloat(clean);
          return isNaN(parsed) ? undefined : Math.round(parsed * 100);
        }
        return val;
      }, z.number().int().positive().optional())
      .optional(),
    priceCents: z
      .preprocess((val) => {
        if (typeof val === 'string') {
          const clean = val.replace(/[R$\s]/g, '').replace(',', '.');
          const parsed = parseFloat(clean);
          return isNaN(parsed) ? undefined : Math.round(parsed * 100);
        }
        return val;
      }, z.number().int().positive().optional())
      .optional(),
    currency: z.string().length(3).optional(),
    categoryId: z.number().int().positive().optional(),
    brandId: z.number().int().positive().optional(),
    sizeIds: z.array(z.number().int().positive()).min(1).optional(),
    images: z.array(imageInputSchema).min(1, 'Pelo menos uma imagem é obrigatória').optional(),
    isFeatured: z.boolean().optional(),
    isCustomizable: z.boolean().optional(),
    colors: colorsSchema.optional(),
    status: statusSchema.optional(),
  }),
});
