import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddVerificationCodeAttempts1796700000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD "reset_password_attempts" integer NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE "email_verifications" ADD "attempts" integer NOT NULL DEFAULT 0`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Remove apenas os contadores criados aqui
    await queryRunner.query(`ALTER TABLE "email_verifications" DROP COLUMN "attempts"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "reset_password_attempts"`);
  }
}
