/** Cores do produto: lista de nomes livres ("Preto", "Branco"), sem tabela global */
export const COLOR_MAX_LENGTH = 30;
export const COLORS_MAX_PER_PRODUCT = 12;

/** Junta espaços repetidos e apara as pontas; descarta vazios e repetidos (sem diferenciar maiúscula) */
export function normalizeColors(colors: readonly string[] | null | undefined): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of colors ?? []) {
    const name = raw.replace(/\s+/g, ' ').trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    result.push(name);
  }
  return result;
}

/** Nome da cor de um item: vazio vira `null` */
export function normalizeColorName(color: string | null | undefined): string | null {
  return color?.replace(/\s+/g, ' ').trim() || null;
}

/**
 * Cor que vai para o item do pedido.
 * - Produto sem cores: a cor enviada é ignorada (`null`).
 * - Produto com cores: precisa ser uma delas (sem diferenciar maiúscula); volta o nome do produto.
 * - Cor ausente ou fora da lista: `undefined`, e quem chamou recusa o pedido.
 */
export function resolveProductColor(
  productColors: readonly string[] | null | undefined,
  color: string | null | undefined,
): string | null | undefined {
  if (!productColors?.length) return null;
  const wanted = normalizeColorName(color)?.toLowerCase();
  if (!wanted) return undefined;
  return productColors.find((c) => c.toLowerCase() === wanted);
}
