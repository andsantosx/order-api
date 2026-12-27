import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  OneToMany,
  JoinColumn,
  DeleteDateColumn,
  CreateDateColumn,
  Index,
  Check,
} from 'typeorm';
import { Category } from './Category';
import { Brand } from './Brand';
import { ProductImage } from './ProductImage';
import { ProductSize } from './ProductSize';
import { Wishlist } from './Wishlist';
import { Money } from '../domain/value-objects/Money';
import { PRODUCT_STATUS, ProductStatus } from '../../constants';

@Entity('products')
@Check('CHK_products_status', `"status" IN ('draft', 'published')`)
@Index('UQ_products_source_url', ['sourceUrl'], {
  unique: true,
  where: '"source_url" IS NOT NULL AND "deleted_at" IS NULL',
})
export class Product {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ length: 255 })
  name!: string;

  @Index()
  @Column({
    name: 'price_cents',
    type: 'bigint',
    comment: 'Preço em centavos',
    transformer: {
      to: (value: number) => value,
      from: (value: string) => parseInt(value, 10),
    },
  })
  priceCents!: number;

  @Column({ type: 'text', nullable: true })
  description?: string;

  @Column({ length: 3 })
  currency!: string;

  @Index()
  @Column({ name: 'is_featured', type: 'boolean', default: false })
  isFeatured!: boolean;

  @Column({ name: 'is_customizable', type: 'boolean', default: false })
  isCustomizable!: boolean;

  /** Cores disponíveis (nomes livres); vazio = produto sem escolha de cor */
  @Column({ type: 'text', array: true, default: () => "'{}'" })
  colors!: string[];

  /** Rascunho não aparece na loja nem pode ser comprado */
  @Column({ type: 'varchar', length: 16, default: PRODUCT_STATUS.PUBLISHED })
  status!: ProductStatus;

  /** Link de origem (normalizado) do produto importado */
  // Fora das leituras por padrão: o fornecedor não aparece na loja
  @Column({ name: 'source_url', type: 'text', nullable: true, select: false })
  sourceUrl?: string | null;

  @ManyToOne(() => Category, (category) => category.products, { nullable: true, eager: true })
  @JoinColumn({ name: 'category_id' })
  category!: Category;

  @ManyToOne(() => Brand, (brand) => brand.products, { nullable: true, eager: true })
  @JoinColumn({ name: 'brand_id' })
  brand!: Brand | null;

  @OneToMany(() => ProductImage, (image) => image.product, { cascade: true })
  images!: ProductImage[];

  @OneToMany(() => ProductSize, (productSize) => productSize.product, { cascade: true })
  sizes!: ProductSize[];

  @OneToMany(() => Wishlist, (wishlist) => wishlist.product)
  wishlist!: Wishlist[];

  @DeleteDateColumn({ name: 'deleted_at' })
  deletedAt?: Date;

  @Index()
  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  /**
   * Domain Getter - Retorna o objeto Money para manipulação segura
   */
  get money(): Money {
    return new Money(this.priceCents);
  }
}
