import { Entity, PrimaryGeneratedColumn, Column, ManyToOne, JoinColumn } from 'typeorm';
import { Product } from './Product';

@Entity('product_images')
export class ProductImage {
  @PrimaryGeneratedColumn('increment')
  id!: number;

  @ManyToOne(() => Product, (product) => product.images, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'product_id' })
  product!: Product;

  @Column()
  url!: string;

  @Column({ default: 0 })
  position!: number;

  /**
   * Foto original, guardada quando o conteúdo da foto foi alterado (ex.: fundo removido).
   * `select: false`: não sai em nenhuma resposta da loja (produto, carrinho, favoritos);
   * quem precisa (PATCH do produto) pede explicitamente.
   */
  @Column({ name: 'original_url', type: 'text', nullable: true, select: false })
  originalUrl?: string | null;
}
