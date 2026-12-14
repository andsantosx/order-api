import { z } from 'zod';

const MAX_LIMIT = 50;

// O intervalo de anos impede pedir uma série diária sem fim
const isoDate = z.iso
  .date('Use o formato YYYY-MM-DD')
  .refine((date) => date >= '2000-01-01' && date <= '2100-12-31', 'Data fora do intervalo aceito');

export const statsOverviewSchema = z.object({
  query: z
    .object({
      from: isoDate.optional(),
      to: isoDate.optional(),
      status: z.coerce.number().int().min(1).max(8).optional(),
      includeCancelled: z
        .enum(['true', 'false'])
        .default('false')
        .transform((value) => value === 'true'),
      payment: z.enum(['pix', 'boleto', 'cartao']).optional(),
      search: z.string().max(100).optional(),
      page: z.coerce.number().int().min(1).max(100000).default(1),
      limit: z.coerce
        .number()
        .int()
        .min(1)
        .default(10)
        .transform((value) => Math.min(value, MAX_LIMIT)),
    })
    .refine(({ from, to }) => !from || !to || from <= to, {
      message: '`from` não pode ser depois de `to`',
      path: ['from'],
    }),
});

export type StatsOverviewQuery = z.infer<typeof statsOverviewSchema>['query'];
