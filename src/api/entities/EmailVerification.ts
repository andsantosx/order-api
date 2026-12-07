import { Entity, PrimaryColumn, Column, CreateDateColumn, UpdateDateColumn } from 'typeorm';

@Entity('email_verifications')
export class EmailVerification {
  @PrimaryColumn()
  email!: string;

  @Column({ length: 6 })
  code!: string;

  @Column({ name: 'expires_at', type: 'timestamp' })
  expiresAt!: Date;

  @Column({ name: 'is_verified', default: false })
  isVerified!: boolean;

  // Erros acumulados no código atual
  @Column({ default: 0 })
  attempts!: number;

  // Códigos pedidos na janela de uma hora que começou em codeWindowStartedAt
  @Column({ name: 'codes_in_window', default: 0 })
  codesInWindow!: number;

  @Column({ name: 'code_window_started_at', type: 'timestamp', default: () => 'now()' })
  codeWindowStartedAt!: Date;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
