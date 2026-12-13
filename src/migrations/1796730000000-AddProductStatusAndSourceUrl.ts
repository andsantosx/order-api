import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Rascunho de produto e origem do link importado.
 * Os produtos que já existem continuam publicados (DEFAULT 'published').
 */
export class AddProductStatusAndSourceUrl1796730000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "status" character varying(16) NOT NULL DEFAULT 'published'`,
    );
    await queryRunner.query(
      `ALTER TABLE "products" ADD CONSTRAINT "CHK_products_status" CHECK ("status" IN ('draft', 'published'))`,
    );
    await queryRunner.query(`ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "source_url" text`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_products_source_url" ON "products" ("source_url") WHERE "source_url" IS NOT NULL AND "deleted_at" IS NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_products_source_url"`);
    await queryRunner.query(`ALTER TABLE "products" DROP COLUMN IF EXISTS "source_url"`);
    await queryRunner.query(
      `ALTER TABLE "products" DROP CONSTRAINT IF EXISTS "CHK_products_status"`,
    );
    // Sem a coluna, rascunho voltaria a aparecer na loja: eles saem antes como excluídos
    await queryRunner.query(
      `UPDATE "products" SET "deleted_at" = now() WHERE "status" = 'draft' AND "deleted_at" IS NULL`,
    );
    await queryRunner.query(`ALTER TABLE "products" DROP COLUMN IF EXISTS "status"`);
  }
}
