import { In, IsNull, QueryFailedError } from 'typeorm';
import { validate as isUuid } from 'uuid';
import { PostgresQueryError } from '../../types/system';
import { AppDataSource } from '../../data-source';
import { Product } from '../entities/Product';
import { Category } from '../entities/Category';
import { Brand } from '../entities/Brand';
import { Size } from '../entities/Size';
import { ProductSize } from '../entities/ProductSize';
import { ProductImage } from '../entities/ProductImage';
import { AppError } from '../middlewares/errorHandler';
import { log } from '../../config/logger';
import {
  ERROR_MESSAGES,
  HTTP_STATUS,
  PRODUCT_STATUS,
  ProductStatus,
  VALIDATION,
} from '../../constants';
import { sanitizeProductData } from '../../utils/sanitizer';
import { executeInTransaction } from '../../utils/transaction';
import { normalizeColors } from '../../utils/colors';
import { injectable } from 'tsyringe';

/**
 * Interface para filtros de produtos
 * Centraliza todos os parâmetros de busca e filtro
 */
export interface ProductFilters {
  /** Busca por texto (nome ou descrição) */
  search?: string;

  /** Preço mínimo em centavos */
  minPrice?: number;

  /** Preço máximo em centavos */
  maxPrice?: number;

  /** IDs ou slugs de categorias para filtrar */
  categories?: string[];

  /** IDs ou slugs de marcas para filtrar */
  brands?: string[];

  /** IDs ou nomes de tamanhos para filtrar */
  sizes?: string[];

  /** Campo para ordenação (price, name, created_at) */
  sortBy?: 'price-low' | 'price-high' | 'newest' | string;

  /** Ordem de ordenação */
  sortOrder?: 'ASC' | 'DESC';

  /** Número da página (1-indexed) */
  page: number;

  /** Itens por página */
  limit: number;

  /** Filtrar apenas produtos em destaque */
  isFeatured?: boolean;

  /** Só a área de admin muda isto; a loja sempre vê apenas os publicados */
  status?: ProductStatus | 'all';
}

/** Foto enviada pelo admin: a URL ou a URL com a cópia original */
export type ProductImageInput = string | { url: string; originalUrl?: string | null };

/** Separa as URLs das fotos e guarda, por URL, a cópia original informada */
function splitImageInputs(images?: ProductImageInput[]) {
  const originals = new Map<string, string>();
  const urls = images?.map((image) => {
    if (typeof image === 'string') return image;
    const url = image.url.trim();
    if (image.originalUrl) originals.set(url, image.originalUrl);
    return image.url;
  });
  return { urls, originals };
}

export interface CreateProductOptions {
  status?: ProductStatus;
  sourceUrl?: string;
  colors?: string[];
}

/**
 * O que falta para um produto poder ir para a loja
 */
export function missingToPublish(product: {
  name?: string;
  priceCents?: number;
  images?: unknown[];
}): ('name' | 'price' | 'images')[] {
  const missing: ('name' | 'price' | 'images')[] = [];
  if (!product.name?.trim()) missing.push('name');
  if (!product.priceCents || product.priceCents <= 0) missing.push('price');
  if (!product.images?.length) missing.push('images');
  return missing;
}

/**
 * Service responsável pela lógica de negócio relacionada a produtos
 *
 * Funcionalidades:
 * - Listagem com filtros avançados (busca, preço, categoria, marca, tamanho)
 * - Paginação e ordenação
 * - Criação e atualização com validação de imagens
 * - Gerenciamento de tamanhos disponíveis
 * - Soft delete (inativação)
 *
 * Validações:
 * - URLs de imagem: whitelist de domínios permitidos
 * - Preços: valores positivos
 * - Sanitização: HTML removido de nome e descrição
 */
@injectable()
export class ProductService {
  private productRepository = AppDataSource.getRepository(Product);
  private categoryRepository = AppDataSource.getRepository(Category);
  private brandRepository = AppDataSource.getRepository(Brand);
  private sizeRepository = AppDataSource.getRepository(Size);
  private productSizeRepository = AppDataSource.getRepository(ProductSize);
  private productImageRepository = AppDataSource.getRepository(ProductImage);

  /**
   * Retorna produtos com filtros, paginação e ordenação
   *
   * Filtros suportados:
   * - **search**: Busca por nome ou descrição (case-insensitive)
   * - **minPrice/maxPrice**: Faixa de preço em centavos
   * - **categories**: Lista de IDs ou slugs de categorias
   * - **brands**: Lista de IDs ou slugs de marcas
   * - **sizes**: Lista de IDs ou nomes de tamanhos
   * - **sortBy**: Campo para ordenação (price/name/created_at)
   * - **sortOrder**: ASC ou DESC
   *
   * @param filters - Parâmetros de busca e filtro
   * @returns Produtos paginados e total de resultados
   *
   * @example
   * // Buscar camisetas Nike entre R$ 50 e R$ 150
   * const result = await productService.getAll({
   *   search: 'camiseta',
   *   minPrice: 5000,  // R$ 50
   *   maxPrice: 15000, // R$ 150
   *   brands: ['nike'],
   *   sortBy: 'price',
   *   sortOrder: 'ASC',
   *   page: 1,
   *   limit: 20
   * });
   */
  async getAll(filters: ProductFilters) {
    const {
      search,
      minPrice,
      maxPrice,
      categories,
      brands,
      sizes,
      sortBy = 'createdAt',
      page = 1,
      limit = 20,
      isFeatured,
      status = PRODUCT_STATUS.PUBLISHED,
    } = filters;
    const skip = (page - 1) * limit;

    const qb = this.productRepository
      .createQueryBuilder('product')
      .leftJoinAndSelect('product.category', 'category')
      .leftJoinAndSelect('product.brand', 'brand')
      .leftJoinAndSelect('product.sizes', 'productSizes')
      .leftJoinAndSelect('productSizes.size', 'size')
      .leftJoinAndSelect('product.images', 'images')
      .addOrderBy('images.position', 'ASC')
      .addOrderBy('size.id', 'ASC')
      .skip(skip)
      .take(limit);

    if (status !== 'all') {
      qb.andWhere('product.status = :status', { status });
    }
    // A origem só vai para a lista do admin
    if (filters.status) {
      qb.addSelect('product.sourceUrl');
    }

    if (sortBy === 'price-low') {
      qb.orderBy('product.priceCents', 'ASC');
    }

    if (sortBy === 'price-high') {
      qb.orderBy('product.priceCents', 'DESC');
    }

    if (!sortBy || sortBy === 'newest') {
      qb.orderBy('product.createdAt', 'DESC');
    }

    if (categories && categories.length > 0) {
      qb.andWhere('category.slug IN (:...categories)', { categories });
    }

    if (brands && brands.length > 0) {
      qb.andWhere('brand.slug IN (:...brands)', { brands });
    }

    if (sizes && sizes.length > 0) {
      // Use joins for reliable M-to-N filtering instead of raw subqueries
      qb.innerJoin('product.sizes', 'ps_filter')
        .innerJoin('ps_filter.size', 's_filter')
        .andWhere('LOWER(s_filter.name) IN (:...sizes)', {
          sizes: sizes.map((s) => s.toLowerCase()),
        });
    }

    if (search) {
      // Case insensitive search in both name and description
      qb.andWhere('(LOWER(product.name) LIKE :search OR LOWER(product.description) LIKE :search)', {
        search: `%${search.toLowerCase()}%`,
      });
    }

    if (minPrice !== undefined) {
      qb.andWhere('product.priceCents >= :minPrice', { minPrice });
    }

    if (maxPrice !== undefined) {
      qb.andWhere('product.priceCents <= :maxPrice', { maxPrice });
    }

    if (isFeatured !== undefined) {
      qb.andWhere('product.isFeatured = :isFeatured', { isFeatured });
    }

    const [data, total] = await qb.getManyAndCount();

    return { data, total, page, limit };
  }

  /**
   * Retorna os filtros disponíveis (facetas) para produtos
   *
   * Útil para construir interfaces de filtro dinâmicas
   * Retorna categorias, marcas e tamanhos disponíveis com contagem de produtos
   *
   * @returns Facetas com categorias, marcas e tamanhos
   *
   * @example
   * const filters = await productService.getAvailableFilters();
   * // { categories: [...], brands: [...], sizes: [...] }
   */
  async getAvailableFilters() {
    const published = { status: PRODUCT_STATUS.PUBLISHED };
    // Get all unique categories that have products
    const categories = await this.categoryRepository
      .createQueryBuilder('category')
      .innerJoin('category.products', 'product', 'product.status = :status', published)
      .select(['category.name', 'category.slug'])
      .distinct(true)
      .orderBy('category.name', 'ASC')
      .getRawMany();

    // Get all unique sizes that are used in products
    const sizes = await this.sizeRepository
      .createQueryBuilder('size')
      .innerJoin('size.productSizes', 'ps')
      .innerJoin('ps.product', 'product', 'product.status = :status', published)
      .select('DISTINCT size.name', 'name')
      .orderBy('size.name', 'ASC')
      .getRawMany();

    // Get all unique brands that have products
    const brands = await this.brandRepository
      .createQueryBuilder('brand')
      .innerJoin('brand.products', 'product', 'product.status = :status', published)
      .select(['brand.name', 'brand.slug'])
      .distinct(true)
      .orderBy('brand.name', 'ASC')
      .getRawMany();

    return {
      categories: categories.map((c) => ({ name: c.category_name, slug: c.category_slug })),
      brands: brands.map((b) => ({ name: b.brand_name, slug: b.brand_slug })),
      sizes: sizes.map((s) => s.name),
    };
  }

  /**
   * Busca um produto específico pelo ID
   * Inclui todas as relações (categoria, marca, tamanhos, imagens)
   *
   * @param id - ID do produto
   * @param includeDrafts - Só para admin: a loja recebe 404 para rascunho
   * @returns Produto encontrado com todas as relações
   * @throws {AppError} 404 - Se o produto não for encontrado
   *
   * @example
   * const product = await productService.getOne('uuid-123');
   */
  async getOne(id: string, includeDrafts = false) {
    const product = await this.productRepository.findOne({
      where: includeDrafts ? { id } : { id, status: PRODUCT_STATUS.PUBLISHED },
      relations: ['category', 'brand', 'sizes', 'sizes.size', 'images'],
      order: {
        sizes: { size: { id: 'ASC' } },
        images: { position: 'ASC' },
      },
    });

    if (!product) {
      log.warn('Produto não encontrado', { productId: id });
      throw new AppError(ERROR_MESSAGES.PRODUCT_NOT_FOUND, HTTP_STATUS.NOT_FOUND);
    }

    if (includeDrafts) {
      const origin = await this.productRepository.findOne({
        where: { id },
        select: { id: true, sourceUrl: true },
      });
      product.sourceUrl = origin?.sourceUrl;
    }

    log.info('Produto encontrado', { productId: id, productName: product.name });
    return product;
  }

  /**
   * Cria um novo produto com suas relações
   *
   * @param name - Nome do produto
   * @param price_cents - Preço em centavos (ex: 4990 = R$ 49,90)
   * @param description - Descrição do produto (opcional)
   * @param currency - Moeda (ex: 'BRL')
   * @param categoryId - ID da categoria
   * @param brandId - ID da marca (opcional)
   * @param sizesData - Array de tamanhos disponíveis
   * @param images - Array de URLs de imagens (opcional)
   * @returns Produto criado com todas as relações
   * @throws {AppError} 404 - Se categoria ou marca não forem encontradas
   * @throws {AppError} 404 - Se algum tamanho não for encontrado
   *
   * @example
   * const product = await productService.create(
   *   'Camiseta Nike',
   *   4990,
   *   'Camiseta esportiva',
   *   'BRL',
   *   1, // categoryId
   *   2, // brandId
   *   [{ sizeId: 1 }, { sizeId: 2 }],
   *   ['https://example.com/image.jpg']
   * );
   */
  async create(
    name: string,
    priceCents: number,
    description: string | undefined,
    currency: string,
    categoryId: number,
    brandId: number | undefined,
    sizesData: { sizeId: number }[],
    images?: ProductImageInput[],
    isFeatured?: boolean,
    isCustomizable?: boolean,
    { status = PRODUCT_STATUS.PUBLISHED, sourceUrl, colors }: CreateProductOptions = {},
  ) {
    if (sourceUrl) await this.assertNewSource(sourceUrl);

    // Sanitização de dados
    const imageInputs = splitImageInputs(images);
    const sanitized = sanitizeProductData({ name, description, images: imageInputs.urls });
    const safeName = sanitized.name || name;
    const safeDescription = sanitized.description;
    const safeImages = sanitized.images || [];

    // Valida se a categoria existe
    const category = await this.categoryRepository.findOneBy({ id: categoryId });
    if (!category) {
      log.warn('Categoria não encontrada ao criar produto', { categoryId });
      throw new AppError(ERROR_MESSAGES.CATEGORY_NOT_FOUND, HTTP_STATUS.NOT_FOUND);
    }

    // Valida se a marca existe (se fornecida)
    let brand = null;
    if (brandId) {
      brand = await this.brandRepository.findOneBy({ id: brandId });
      if (!brand) {
        log.warn('Marca não encontrada ao criar produto', { brandId });
        throw new AppError(ERROR_MESSAGES.BRAND_NOT_FOUND, HTTP_STATUS.NOT_FOUND);
      }
    }

    // Valida tamanhos primeiro
    let productSizes: ProductSize[] = [];
    if (sizesData && sizesData.length > 0) {
      const sizeIds = sizesData.map((s) => s.sizeId);
      const foundSizes = await this.sizeRepository.findByIds(sizeIds);

      if (foundSizes.length !== sizeIds.length) {
        log.warn('Tamanhos não encontrados ao criar produto', {
          requested: sizeIds.length,
          found: foundSizes.length,
        });
        throw new AppError('Um ou mais tamanhos não foram encontrados', HTTP_STATUS.NOT_FOUND);
      }

      // Cria entidades ProductSize (cascade vai salvar automaticamente)
      productSizes = sizesData.map((item) => {
        const size = foundSizes.find((s) => s.id === item.sizeId)!;
        return this.productSizeRepository.create({
          size: size,
        });
      });
    }

    // Cria entidades ProductImage (cascade vai salvar automaticamente)
    const productImages = safeImages.map((url, index) =>
      this.productImageRepository.create({
        url,
        position: index,
        originalUrl: imageInputs.originals.get(url) ?? null,
      }),
    );
    if (productImages.length > 0) {
      log.info('Imagens preparadas para produto', { count: productImages.length });
    }

    // Prepara produto COM todas as relações
    const product = this.productRepository.create({
      name: safeName,
      priceCents,
      description: safeDescription,
      currency,
      category,
      brand: brand || undefined,
      sizes: productSizes,
      images: productImages,
      isFeatured: isFeatured || false,
      isCustomizable: isCustomizable || false,
      colors: normalizeColors(colors),
      status,
      sourceUrl,
    });

    // Salva produto com cascade - salva imagens e tamanhos automaticamente
    const savedProduct = await this.saveUnlessDuplicate(product, sourceUrl);

    log.info('Novo produto criado', {
      productId: savedProduct.id,
      name: savedProduct.name,
      price: priceCents / 100,
    });

    return this.getOne(savedProduct.id, true);
  }

  /**
   * Cria o rascunho de um produto importado por link.
   * Diferente do `create`, aceita preço zero, sem categoria e sem foto: o admin completa depois.
   */
  async createDraft(data: {
    name: string;
    priceCents: number;
    description?: string;
    currency: string;
    sizeIds: number[];
    images: ProductImageInput[];
    sourceUrl: string;
  }) {
    const imageInputs = splitImageInputs(data.images);
    const sanitized = sanitizeProductData({
      name: data.name,
      description: data.description,
      images: imageInputs.urls,
    });
    const sizes = data.sizeIds.length
      ? await this.sizeRepository.findBy({ id: In(data.sizeIds) })
      : [];

    const product = this.productRepository.create({
      name: sanitized.name,
      priceCents: data.priceCents,
      description: sanitized.description?.slice(0, VALIDATION.PRODUCT_DESCRIPTION_MAX_LENGTH),
      currency: data.currency,
      status: PRODUCT_STATUS.DRAFT,
      sourceUrl: data.sourceUrl,
      sizes: sizes.map((size) => this.productSizeRepository.create({ size })),
      images: (sanitized.images ?? []).map((url, position) =>
        this.productImageRepository.create({
          url,
          position,
          originalUrl: imageInputs.originals.get(url) ?? null,
        }),
      ),
    });
    const saved = await this.saveUnlessDuplicate(product, data.sourceUrl);

    log.info('Rascunho importado criado', { productId: saved.id });
    return this.getOne(saved.id, true);
  }

  /**
   * Produto que já veio deste link (os excluídos não contam)
   */
  async findIdBySourceUrl(sourceUrl: string): Promise<string | undefined> {
    const product = await this.productRepository.findOne({
      where: { sourceUrl },
      select: { id: true },
    });
    return product?.id;
  }

  /**
   * @throws {AppError} 409 DUPLICATE_SOURCE, com o productId de quem já veio deste link
   */
  async assertNewSource(sourceUrl: string): Promise<void> {
    const existing = await this.findIdBySourceUrl(sourceUrl);
    if (!existing) return;
    throw new AppError(
      'Este link já foi importado.',
      HTTP_STATUS.CONFLICT,
      true,
      'DUPLICATE_SOURCE',
      { productId: existing },
    );
  }

  /** Dois pedidos com o mesmo link ao mesmo tempo: o índice único decide e o segundo leva 409 */
  private async saveUnlessDuplicate(product: Product, sourceUrl?: string): Promise<Product> {
    try {
      return await this.productRepository.save(product);
    } catch (error) {
      if (
        sourceUrl &&
        error instanceof QueryFailedError &&
        (error.driverError as PostgresQueryError).code === '23505'
      ) {
        await this.assertNewSource(sourceUrl);
      }
      throw error;
    }
  }

  /**
   * Atualiza um produto existente (Transactional)
   *
   * Permite atualizar qualquer campo do produto, incluindo suas relações
   * com categorias, marcas, tamanhos e imagens
   *
   * @param id - ID do produto a ser atualizado
   * @param data - Dados a serem atualizados
   * @returns Produto atualizado com todas as relações
   * @throws {AppError} 404 - Se produto, categoria, marca ou tamanho não forem encontrados
   *
   * @example
   * const updated = await productService.update('uuid-123', {
   *   name: 'Novo Nome',
   *   price_cents: 5990,
   *   images: ['https://new-image.jpg']
   * });
   */
  async update(
    id: string,
    data: {
      name?: string;
      priceCents?: number;
      description?: string;
      currency?: string;
      categoryId?: number;
      brandId?: number | null;
      sizes?: { sizeId: number }[];
      images?: ProductImageInput[];
      isFeatured?: boolean;
      isCustomizable?: boolean;
      colors?: string[];
      status?: ProductStatus;
    },
  ) {
    // Sanitização de dados de entrada
    const imageInputs = splitImageInputs(data.images);
    const sanitized = sanitizeProductData({
      name: data.name,
      description: data.description,
      images: imageInputs.urls,
    });

    // Executa toda a atualização dentro de uma transação para garantir integridade
    return executeInTransaction(async (entityManager) => {
      const productRepo = entityManager.getRepository(Product);
      const categoryRepo = entityManager.getRepository(Category);
      const brandRepo = entityManager.getRepository(Brand);
      const sizeRepo = entityManager.getRepository(Size);
      const productImageRepo = entityManager.getRepository(ProductImage);
      const productSizeRepo = entityManager.getRepository(ProductSize);

      const product = await productRepo.findOne({
        where: { id },
        relations: ['sizes', 'images'],
      });

      if (!product) {
        log.warn('Produto não encontrado para atualização', { productId: id });
        throw new AppError(ERROR_MESSAGES.PRODUCT_NOT_FOUND, HTTP_STATUS.NOT_FOUND);
      }

      // Atualiza campos básicos
      if (data.name !== undefined) product.name = sanitized.name!;
      if (data.priceCents !== undefined) product.priceCents = data.priceCents;
      if (data.description !== undefined) product.description = sanitized.description;
      if (data.currency !== undefined) product.currency = data.currency;
      if (data.isFeatured !== undefined) product.isFeatured = data.isFeatured;
      if (data.isCustomizable !== undefined) product.isCustomizable = data.isCustomizable;
      if (data.colors !== undefined) product.colors = normalizeColors(data.colors);

      // Atualiza categoria se fornecida
      if (data.categoryId !== undefined) {
        const category = await categoryRepo.findOneBy({ id: data.categoryId });
        if (!category) {
          log.warn('Categoria não encontrada ao atualizar produto', {
            categoryId: data.categoryId,
          });
          throw new AppError(ERROR_MESSAGES.CATEGORY_NOT_FOUND, HTTP_STATUS.NOT_FOUND);
        }
        product.category = category;
      }

      // Atualiza marca se fornecida
      if (data.brandId !== undefined) {
        if (data.brandId === null) {
          product.brand = null;
          log.info('Marca removida do produto', { productId: id });
        }

        if (data.brandId !== null) {
          const brand = await brandRepo.findOneBy({ id: data.brandId });
          if (!brand) {
            log.warn('Marca não encontrada ao atualizar produto', { brandId: data.brandId });
            throw new AppError(ERROR_MESSAGES.BRAND_NOT_FOUND, HTTP_STATUS.NOT_FOUND);
          }
          product.brand = brand;
        }
      }

      // Atualiza imagens se fornecidas
      if (sanitized.images) {
        // A tela de edição reenvia só as URLs: a cópia original das fotos que ficam é preservada
        const originals = new Map(imageInputs.originals);
        const stored = await productImageRepo.find({
          where: { product: { id } },
          select: { id: true, url: true, originalUrl: true },
        });
        for (const old of stored) {
          if (old.originalUrl && !originals.has(old.url)) originals.set(old.url, old.originalUrl);
        }

        // Remove imagens antigas primeiro (previne linhas órfãs)
        if (product.images && product.images.length > 0) {
          await productImageRepo.remove(product.images);
          log.info('Imagens antigas removidas', { productId: id, count: product.images.length });
        }

        // Cria novas entidades ProductImage (cascade vai salvar)
        const productImages = sanitized.images.map((url, index) =>
          productImageRepo.create({
            url,
            position: index,
            originalUrl: originals.get(url) ?? null,
            product, // Vincula explicitamente ao produto
          }),
        );

        // Atribui novas imagens ao produto
        product.images = productImages;
        log.info('Novas imagens atribuídas', { productId: id, count: productImages.length });
      }

      // Atualiza tamanhos se fornecidos
      if (data.sizes) {
        const sizeIds = data.sizes.map((s) => s.sizeId);
        const foundSizes = await sizeRepo.findByIds(sizeIds);

        if (foundSizes.length !== sizeIds.length) {
          log.warn('Tamanhos não encontrados ao atualizar produto', {
            productId: id,
            requested: sizeIds.length,
            found: foundSizes.length,
          });
          throw new AppError('Um ou mais tamanhos não foram encontrados', HTTP_STATUS.NOT_FOUND);
        }

        // Remove tamanhos antigos primeiro (previne linhas órfãs)
        if (product.sizes && product.sizes.length > 0) {
          await productSizeRepo.remove(product.sizes);
          log.info('Tamanhos antigos removidos', { productId: id, count: product.sizes.length });
        }

        // Cria novas entidades ProductSize (cascade vai salvar)
        const productSizes = data.sizes.map((item) => {
          const size = foundSizes.find((s) => s.id === item.sizeId)!;
          return productSizeRepo.create({
            size: size,
            product, // Vincula explicitamente ao produto
          });
        });

        // Atribui novos tamanhos ao produto
        product.sizes = productSizes;
        log.info('Novos tamanhos atribuídos', { productId: id, count: productSizes.length });
      }

      // Publicar exige o mínimo para a loja; o resultado já inclui o que veio neste pedido
      if (data.status === PRODUCT_STATUS.PUBLISHED && product.status === PRODUCT_STATUS.DRAFT) {
        const missing = missingToPublish(product);
        if (missing.length > 0) {
          throw new AppError(
            'Para publicar, preencha nome, preço maior que zero e pelo menos uma foto.',
            HTTP_STATUS.UNPROCESSABLE_ENTITY,
            true,
            'NOT_READY',
            { missing },
          );
        }
      }
      if (data.status !== undefined) product.status = data.status;

      // Salva produto com cascade - atualiza imagens e tamanhos automaticamente
      await productRepo.save(product);

      log.info('Produto atualizado', { productId: id, name: product.name });

      // Lê pela própria transação: fora dela a resposta ainda mostraria os dados antigos
      return productRepo.findOne({
        where: { id },
        relations: ['category', 'brand', 'sizes', 'sizes.size', 'images'],
        order: {
          sizes: { size: { id: 'ASC' } },
          images: { position: 'ASC' },
        },
      });
    });
  }

  /**
   * Exclusão lógica, só de rascunho. Reverter é limpar `deleted_at`, exceto se o mesmo link
   * (`source_url`) já foi reimportado: aí o índice único `UQ_products_source_url` recusa a
   * restauração.
   *
   * @throws {AppError} 404 - Se o produto não existe ou já foi excluído
   * @throws {AppError} 422 NOT_DRAFT - Se o produto está publicado
   */
  async delete(id: string): Promise<void> {
    if (isUuid(id)) {
      // O status vai no próprio UPDATE: publicar ao mesmo tempo não escapa do filtro
      const { affected } = await this.productRepository.softDelete({
        id,
        status: PRODUCT_STATUS.DRAFT,
        deletedAt: IsNull(),
      });
      if (affected) {
        log.info('Rascunho excluído', { productId: id });
        return;
      }
      if (await this.productRepository.findOneBy({ id })) {
        throw new AppError(
          'Só é possível excluir produto em rascunho.',
          HTTP_STATUS.UNPROCESSABLE_ENTITY,
          true,
          'NOT_DRAFT',
        );
      }
    }
    log.warn('Produto não encontrado para remoção', { productId: id });
    throw new AppError(ERROR_MESSAGES.PRODUCT_NOT_FOUND, HTTP_STATUS.NOT_FOUND);
  }
}
