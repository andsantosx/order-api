import type { HTMLElement } from 'node-html-parser';

export type ImportField = 'name' | 'price' | 'description' | 'images' | 'sizes';

export type MissingReason =
  | 'not_found'
  | 'blocked_by_site'
  | 'timeout'
  | 'render_failed'
  | 'image_download_failed';

export interface MissingEntry {
  field: ImportField;
  reason: MissingReason;
}

export type Layer =
  | 'json-ld'
  | 'opengraph'
  | 'meta'
  | 'embedded'
  | 'shopify'
  | 'vtex'
  | 'nuvemshop'
  | 'woocommerce'
  | 'mercadolivre'
  | 'browser';

export interface Variant {
  size?: string;
  color?: string;
  priceCents?: number;
}

/** O que uma camada conseguiu ler; tudo é opcional */
export interface PartialProduct {
  name?: string;
  description?: string;
  priceCents?: number;
  /** A origem cobra preços diferentes conforme a variação */
  priceVaries?: boolean;
  currency?: string;
  images?: string[];
  sizes?: string[];
  variants?: Variant[];
}

export interface ProductData extends PartialProduct {
  images: string[];
  sizes: string[];
  variants: Variant[];
  /** Camada que preencheu cada campo */
  layers: Partial<Record<ImportField, Layer>>;
}

export interface Page {
  url: URL;
  html: string;
  root: HTMLElement;
}

export type GetJson = (url: string) => Promise<unknown>;

/** Leitor de uma plataforma de loja */
export interface PlatformReader {
  layer: Layer;
  matches(page: Page): boolean;
  /** Só o que já está no HTML; não usa rede */
  fromHtml?(page: Page): PartialProduct;
  /** JSON público do próprio site; sempre pelo leitor seguro */
  fromApi?(page: Page, getJson: GetJson): Promise<PartialProduct>;
}
