import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddResetPasswordRequestLimit1796720000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD "reset_codes_in_window" integer NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD "reset_code_window_started_at" TIMESTAMP NOT NULL DEFAULT now()`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Remove apenas as colunas criadas aqui
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "reset_code_window_started_at"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "reset_codes_in_window"`);
  }
}
