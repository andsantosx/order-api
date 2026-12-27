import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Cor como opção do produto. Aditiva: produto existente fica com `{}` (sem escolha de cor)
 * e os itens de carrinho e pedido que já existem ficam sem cor (NULL).
 */
export class AddColorToProductsAndItems1796740000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "colors" text[] NOT NULL DEFAULT '{}'`,
    );
    await queryRunner.query(
      `ALTER TABLE "cart_items" ADD COLUMN IF NOT EXISTS "color" character varying(30)`,
    );
    await queryRunner.query(
      `ALTER TABLE "order_items" ADD COLUMN IF NOT EXISTS "color" character varying(30)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "order_items" DROP COLUMN IF EXISTS "color"`);
    await queryRunner.query(`ALTER TABLE "cart_items" DROP COLUMN IF EXISTS "color"`);
    await queryRunner.query(`ALTER TABLE "products" DROP COLUMN IF EXISTS "colors"`);
  }
}
