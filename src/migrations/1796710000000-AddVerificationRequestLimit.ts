import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddVerificationRequestLimit1796710000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "email_verifications" ADD "codes_in_window" integer NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE "email_verifications" ADD "code_window_started_at" TIMESTAMP NOT NULL DEFAULT now()`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Remove apenas as colunas criadas aqui
    await queryRunner.query(
      `ALTER TABLE "email_verifications" DROP COLUMN "code_window_started_at"`,
    );
    await queryRunner.query(`ALTER TABLE "email_verifications" DROP COLUMN "codes_in_window"`);
  }
}
