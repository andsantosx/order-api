import { Entity, PrimaryGeneratedColumn, Column, OneToMany, CreateDateColumn } from 'typeorm';
import { Order } from './Order';
import { Wishlist } from './Wishlist';

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column()
  name!: string;

  @Column({ unique: true })
  email!: string;

  @Column({ name: 'password_hash', select: false })
  passwordHash!: string;

  @Column({ default: false })
  isAdmin!: boolean;

  @Column({ nullable: true, unique: true })
  document!: string;

  @Column({ nullable: true })
  phone?: string;

  @Column({ name: 'accepted_terms', default: false })
  acceptedTerms!: boolean;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @OneToMany(() => Order, (order) => order.user)
  orders!: Order[];

  @OneToMany(() => Wishlist, (wishlist) => wishlist.user)
  wishlist!: Wishlist[];

  @Column({ name: 'reset_password_code', nullable: true, select: false })
  resetPasswordCode?: string;

  @Column({ name: 'reset_password_expires_at', nullable: true, select: false })
  resetPasswordExpiresAt?: Date;

  // Erros acumulados no código atual
  @Column({ name: 'reset_password_attempts', default: 0, select: false })
  resetPasswordAttempts?: number;

  // Códigos de recuperação enviados na janela de uma hora que começou em resetCodeWindowStartedAt
  @Column({ name: 'reset_codes_in_window', default: 0, select: false })
  resetCodesInWindow?: number;

  @Column({
    name: 'reset_code_window_started_at',
    type: 'timestamp',
    default: () => 'now()',
    select: false,
  })
  resetCodeWindowStartedAt?: Date;

  /**
   * Método toJSON para sanitizar a saída automática da API.
   * Mascara dados sensíveis antes de enviar ao frontend.
   */
  toJSON() {
    const {
      passwordHash: _passwordHash,
      resetPasswordCode: _resetPasswordCode,
      resetPasswordExpiresAt: _resetPasswordExpiresAt,
      resetPasswordAttempts: _resetPasswordAttempts,
      resetCodesInWindow: _resetCodesInWindow,
      resetCodeWindowStartedAt: _resetCodeWindowStartedAt,
      ...user
    } = this;
    return user;
  }
}
