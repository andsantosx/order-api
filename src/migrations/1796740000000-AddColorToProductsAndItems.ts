import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Cor como opção do produto. Aditiva: produto existente fica com `{}` (sem escolha de cor)
 * e os itens de carrinho e pedido que já existem ficam sem cor (NULL).
 * Também guarda a foto original (`product_images.original_url`) quando a API altera o conteúdo
 * da foto (ex.: fundo removido); as fotos já cadastradas ficam com NULL.
 */
export class AddColorToProductsAndItems1796740000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    // Falha rápido em vez de travar a loja atrás de uma query longa
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(
      `ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "colors" text[] NOT NULL DEFAULT '{}'`,
    );
    await queryRunner.query(
      `ALTER TABLE "cart_items" ADD COLUMN IF NOT EXISTS "color" character varying(30)`,
    );
    await queryRunner.query(
      `ALTER TABLE "order_items" ADD COLUMN IF NOT EXISTS "color" character varying(30)`,
    );
    await queryRunner.query(
      `ALTER TABLE "product_images" ADD COLUMN IF NOT EXISTS "original_url" text`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`ALTER TABLE "product_images" DROP COLUMN IF EXISTS "original_url"`);
    await queryRunner.query(`ALTER TABLE "order_items" DROP COLUMN IF EXISTS "color"`);
    await queryRunner.query(`ALTER TABLE "cart_items" DROP COLUMN IF EXISTS "color"`);
    await queryRunner.query(`ALTER TABLE "products" DROP COLUMN IF EXISTS "colors"`);
  }
}
