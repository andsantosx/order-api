import { PRODUCT_STATUS } from '../constants';

/**
 * Tira os rascunhos da lista de produtos de uma categoria ou marca antes de ela ir para a loja
 */
export function onlyPublishedProducts<T extends { products?: { status: string }[] }>(owner: T): T {
  if (owner.products) {
    owner.products = owner.products.filter((p) => p.status === PRODUCT_STATUS.PUBLISHED);
  }
  return owner;
}
