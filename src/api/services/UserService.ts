import { LessThan, MoreThan } from 'typeorm';
import { AppDataSource } from '../../data-source';
import { User } from '../entities/User';
import { EmailVerification } from '../entities/EmailVerification';
import { AppError } from '../middlewares/errorHandler';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { env } from '../../config/env';
import { UserResponse } from '../../types';
import { sanitizeUserData } from '../../utils/sanitizer';
import { SECURITY, ERROR_MESSAGES, HTTP_STATUS } from '../../constants';
import { CPF } from '../domain/value-objects/CPF';
import { Password as PasswordVO } from '../domain/value-objects/Password';
import { EmailService } from './EmailService';
import { injectable, inject } from 'tsyringe';
import { trackBackgroundTask } from '../../utils/backgroundTasks';
import { secureCompare } from '../../utils/secureCompare';
import crypto from 'crypto';

// Mesma resposta para e-mail inexistente, código errado e tentativas esgotadas
const INVALID_RESET_CODE =
  'Código inválido ou e-mail não encontrado. Após 5 erros, peça um novo código.';

const generateCode = (): string => crypto.randomInt(100000, 1000000).toString();

/**
 * Service responsável pela lógica de negócio relacionada a usuários
 * Gerencia autenticação, registro e perfil de usuários
 */
@injectable()
export class UserService {
  private userRepository = AppDataSource.getRepository(User);
  private emailVerificationRepository = AppDataSource.getRepository(EmailVerification);

  /**
   * Registra um novo usuário no sistema
   *
   * @param name - Nome do usuário
   * @param email - Email do usuário (será normalizado)
   * @param password - Senha em texto plano (será hasheada)
   * @param acceptedTerms - Flag de aceite dos termos
   * @returns Dados do usuário criado (sem senha)
   * @throws {AppError} 400 - Se o email já estiver em uso ou termos não aceitos
   *
   * @example
   * const user = await userService.register('João Silva', 'joao@example.com', 'senha123', true);
   */
  async register(
    name: string,
    email: string,
    password: string,
    acceptedTerms: boolean,
    document?: string,
    phone?: string,
  ): Promise<UserResponse> {
    // Verifica aceite dos termos
    if (!acceptedTerms) {
      throw new AppError(ERROR_MESSAGES.TERMS_NOT_ACCEPTED, HTTP_STATUS.BAD_REQUEST);
    }

    // Valida complexidade da senha via Value Object (Domain Layer)
    new PasswordVO(password);

    // Valida CPF se fornecido
    if (document) {
      new CPF(document); // O construtor valida e lança AppError se inválido
    }

    // Sanitiza os dados de entrada para prevenir XSS
    const sanitized = sanitizeUserData({ name, email });

    // Verifica se o email já está em uso
    const existingUser = await this.userRepository.findOneBy({ email: sanitized.email });
    if (existingUser) {
      throw new AppError(ERROR_MESSAGES.USER_EXISTS, HTTP_STATUS.BAD_REQUEST);
    }

    const passwordHash = await bcrypt.hash(password, SECURITY.BCRYPT_SALT_ROUNDS);

    // Verifica se o e-mail foi validado via OTP
    const verification = await this.emailVerificationRepository.findOneBy({
      email: sanitized.email,
      isVerified: true,
    });

    if (!verification) {
      throw new AppError(
        'E-mail não verificado. Por favor, confirme seu e-mail antes de criar a conta.',
        HTTP_STATUS.BAD_REQUEST,
      );
    }

    const user = this.userRepository.create({
      name: sanitized.name,
      email: sanitized.email,
      passwordHash: passwordHash,
      isAdmin: false,
      document: document || undefined,
      phone: phone || undefined,
      acceptedTerms: true,
    });

    await this.userRepository.save(user);

    // Remove a verificação após o registro bem sucedido
    await this.emailVerificationRepository.remove(verification);

    // Envia e-mail de boas-vindas (assíncrono, não bloqueia o retorno)
    trackBackgroundTask(this.emailService.sendWelcomeEmail(user.email, user.name));

    // Retorna dados do usuário sem informações sensíveis
    return this.getSanitizedUserOutput(user);
  }

  /**
   * Autentica um usuário e gera um token JWT
   *
   * @param email - Email do usuário
   * @param password - Senha em texto plano
   * @returns Objeto contendo dados do usuário e token JWT
   * @throws {AppError} 401 - Se as credenciais forem inválidas
   *
   * @example
   * const { user, token } = await userService.login('joao@example.com', 'senha123');
   */
  async login(email: string, password: string) {
    // Normaliza o email para busca
    const sanitized = sanitizeUserData({ email });

    // Busca usuário explicitando a seleção do hash da senha (que é oculta por padrão)
    const user = await this.userRepository
      .createQueryBuilder('user')
      .addSelect('user.passwordHash')
      .where('user.email = :email', { email: sanitized.email })
      .getOne();

    if (!user) {
      // Artificial delay to prevent brute-force
      await new Promise((resolve) => setTimeout(resolve, 1000 + Math.random() * 1000));
      // Mensagem genérica para não revelar se o email existe
      throw new AppError(ERROR_MESSAGES.INVALID_CREDENTIALS, HTTP_STATUS.UNAUTHORIZED);
    }

    // Verifica se a senha é válida
    const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
    if (!isPasswordValid) {
      // Artificial delay to prevent brute-force
      await new Promise((resolve) => setTimeout(resolve, 1000 + Math.random() * 1000));
      throw new AppError(ERROR_MESSAGES.INVALID_CREDENTIALS, HTTP_STATUS.UNAUTHORIZED);
    }

    // Gera token JWT com dados do usuário
    const token = jwt.sign(
      { userId: user.id, email: user.email, isAdmin: user.isAdmin },
      env.JWT_SECRET, // Usa o secret validado (sem fallback inseguro)
      { expiresIn: SECURITY.JWT_EXPIRATION },
    );

    return {
      user: this.getSanitizedUserOutput(user),
      token,
    };
  }

  /**
   * Busca o perfil do usuário autenticado
   *
   * @param userId - ID do usuário
   * @returns Dados do perfil do usuário (sem senha)
   * @throws {AppError} 404 - Se o usuário não for encontrado
   */
  async getProfile(userId: string): Promise<UserResponse> {
    const user = await this.userRepository.findOneBy({ id: userId });
    if (!user) {
      throw new AppError(ERROR_MESSAGES.USER_NOT_FOUND, HTTP_STATUS.NOT_FOUND);
    }

    return this.getSanitizedUserOutput(user);
  }

  /**
   * Atualiza o perfil do usuário
   *
   * @param userId - ID do usuário a ser atualizado
   * @param data - Dados a serem atualizados (name, email, password)
   * @returns Dados atualizados do usuário (sem senha)
   * @throws {AppError} 404 - Se o usuário não for encontrado
   * @throws {AppError} 400 - Se o email já estiver em uso por outro usuário
   */
  async updateProfile(
    userId: string,
    data: { name?: string; email?: string; password?: string; document?: string; phone?: string },
  ): Promise<UserResponse> {
    const user = await this.userRepository.findOneBy({ id: userId });
    if (!user) {
      throw new AppError(ERROR_MESSAGES.USER_NOT_FOUND, HTTP_STATUS.NOT_FOUND);
    }

    // Valida CPF se fornecido
    if (data.document) {
      new CPF(data.document); // O construtor valida e lança AppError se inválido
    }

    // Sanitiza os dados de entrada
    const sanitized = sanitizeUserData(data);

    // Atualiza nome se fornecido
    if (sanitized.name) {
      user.name = sanitized.name;
    }

    // Atualiza email se fornecido e disponível
    if (sanitized.email) {
      const existingUser = await this.userRepository.findOneBy({ email: sanitized.email });
      if (existingUser && existingUser.id !== userId) {
        throw new AppError(ERROR_MESSAGES.EMAIL_IN_USE, HTTP_STATUS.BAD_REQUEST);
      }
      user.email = sanitized.email;
    }

    // Atualiza senha se fornecida
    if (data.password) {
      new PasswordVO(data.password);
      user.passwordHash = await bcrypt.hash(data.password, SECURITY.BCRYPT_SALT_ROUNDS);
    }

    // CPF (document) update is disabled

    // Atualiza telefone se fornecido
    if (data.phone) {
      user.phone = data.phone;
    }

    await this.userRepository.save(user);

    return this.getSanitizedUserOutput(user);
  }

  /**
   * Solicita a recuperação de senha
   */
  async forgotPassword(email: string): Promise<void> {
    const sanitized = sanitizeUserData({ email });
    const user = await this.userRepository.findOneBy({ email: sanitized.email });

    // Gera código de 6 dígitos
    const code = generateCode();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 minutos

    // Sem conta ou com os códigos da hora esgotados: sucesso silencioso, sem enviar e-mail,
    // para a resposta não revelar nenhum dos dois casos
    if (!user || !(await this.saveResetCode(user.id, code, expiresAt))) {
      // Pequeno delay para evitar timing attacks
      await new Promise((resolve) => setTimeout(resolve, 500 + Math.random() * 500));
      return;
    }

    // Envia o email
    await this.emailService.sendPasswordResetEmail(user.email, user.name, code);
  }

  /**
   * Grava o código de recuperação, respeitando o limite de códigos por conta.
   * Cada código novo devolve as tentativas, então sem esse limite elas seriam infinitas.
   * É um único comando para o limite valer entre instâncias e pedidos simultâneos.
   *
   * @returns false se a conta já esgotou os códigos desta hora (nada é alterado)
   */
  private async saveResetCode(userId: string, code: string, expiresAt: Date): Promise<boolean> {
    // A janela recomeça no primeiro pedido ou depois de uma hora, sempre pelo relógio do banco
    const startsWindow = `(reset_codes_in_window = 0
      OR reset_code_window_started_at <= now() - interval '1 hour')`;

    // Em UPDATE, o driver do Postgres devolve [linhas, quantidade alterada]
    const [, affected]: [unknown, number] = await this.userRepository.query(
      `UPDATE users SET
         reset_password_code = $2,
         reset_password_expires_at = $3,
         reset_password_attempts = 0,
         reset_codes_in_window = CASE WHEN ${startsWindow} THEN 1 ELSE reset_codes_in_window + 1 END,
         reset_code_window_started_at =
           CASE WHEN ${startsWindow} THEN now() ELSE reset_code_window_started_at END
       WHERE id = $1 AND (${startsWindow} OR reset_codes_in_window < $4)`,
      [userId, code, expiresAt, SECURITY.MAX_CODES_PER_EMAIL_PER_HOUR],
    );

    return affected > 0;
  }

  /**
   * Verifica se o código de recuperação é válido
   */
  async verifyCode(email: string, code: string): Promise<boolean> {
    await this.checkResetCode(email, code);
    return true;
  }

  /**
   * Redefine a senha do usuário usando o código de verificação
   */
  async resetPassword(email: string, code: string, password: PasswordVO): Promise<void> {
    const user = await this.checkResetCode(email, code);
    const passwordHash = await bcrypt.hash(password.toString(), SECURITY.BCRYPT_SALT_ROUNDS);

    // Troca a senha e consome o código numa só operação: ele vale uma única vez
    const result = await this.userRepository.update(
      { id: user.id, resetPasswordCode: code },
      {
        passwordHash,
        // undefined seria ignorado pelo TypeORM e o código continuaria válido
        resetPasswordCode: () => 'NULL',
        resetPasswordExpiresAt: () => 'NULL',
        resetPasswordAttempts: 0,
      },
    );

    if (!result.affected) {
      throw new AppError(INVALID_RESET_CODE, HTTP_STATUS.BAD_REQUEST);
    }
  }

  private async checkResetCode(email: string, code: string): Promise<User> {
    const sanitized = sanitizeUserData({ email });
    const where = { email: sanitized.email };

    // A tentativa é reservada no banco antes de comparar, para o limite valer entre instâncias
    // e requisições simultâneas
    const claimed = await this.userRepository.increment(
      { ...where, resetPasswordAttempts: LessThan(SECURITY.MAX_CODE_ATTEMPTS) },
      'resetPasswordAttempts',
      1,
    );

    const user = claimed.affected
      ? await this.userRepository
          .createQueryBuilder('user')
          .addSelect('user.resetPasswordCode')
          .addSelect('user.resetPasswordExpiresAt')
          .where('user.email = :email', where)
          .getOne()
      : null;

    if (!user?.resetPasswordCode || !secureCompare(code, user.resetPasswordCode)) {
      throw new AppError(INVALID_RESET_CODE, HTTP_STATUS.BAD_REQUEST);
    }

    // Acerto não gasta tentativa
    await this.userRepository.decrement(
      { ...where, resetPasswordAttempts: MoreThan(0) },
      'resetPasswordAttempts',
      1,
    );

    if (user.resetPasswordExpiresAt && user.resetPasswordExpiresAt < new Date()) {
      throw new AppError('Código expirado', HTTP_STATUS.BAD_REQUEST);
    }

    return user;
  }

  /**
   * Verifica se um e-mail já possui conta cadastrada na plataforma
   * @param email - E-mail a ser verificado
   * @returns { userExists: boolean }
   */
  async checkEmailStatus(email: string): Promise<{ userExists: boolean }> {
    const sanitized = sanitizeUserData({ email });
    const user = await this.userRepository.findOneBy({ email: sanitized.email });

    return { userExists: !!user };
  }

  /**
   * Solicita um código de verificação para e-mail (Checkout ou Cadastro)
   */
  async requestEmailVerification(email: string): Promise<void> {
    const sanitized = sanitizeUserData({ email });

    // Gera código de 6 dígitos
    const code = generateCode();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 minutos

    const refused = await this.savePendingVerification(sanitized.email!, code, expiresAt);
    if (refused) {
      // Só manda usar o último código se ele ainda servir; o `code` abre esse campo no site
      if (refused.lastCodeUsable) {
        throw new AppError(
          'Muitos códigos pedidos para este e-mail. Use o último recebido ou tente em 1 hora.',
          HTTP_STATUS.TOO_MANY_REQUESTS,
          true,
          'VERIFICATION_CODE_LIMIT',
        );
      }
      const minutes = refused.waitMinutes === 1 ? '1 minuto' : `${refused.waitMinutes} minutos`;
      throw new AppError(
        `Limite de códigos atingido para este e-mail. Tente de novo em ${minutes}.`,
        HTTP_STATUS.TOO_MANY_REQUESTS,
      );
    }

    // Envia o e-mail com o código
    await this.emailService.sendEmailVerificationEmail(sanitized.email!, code);
  }

  /**
   * Grava o código pendente, respeitando o limite de códigos por e-mail.
   * O limite é decidido num único comando, que vale entre instâncias e pedidos simultâneos.
   * Mesmo ao recusar, o ON CONFLICT trava a linha até o fim da transação, então o estado
   * lido em seguida é o mesmo que levou à recusa.
   *
   * @returns null se gravou; se o e-mail esgotou os códigos desta hora (nada é alterado),
   * se o último código ainda serve e quantos minutos faltam para liberar outro
   */
  private async savePendingVerification(
    email: string,
    code: string,
    expiresAt: Date,
  ): Promise<{ lastCodeUsable: boolean; waitMinutes: number } | null> {
    // A janela recomeça no primeiro pedido ou depois de uma hora, sempre pelo relógio do banco
    const startsWindow = `(v.codes_in_window = 0
      OR v.code_window_started_at <= now() - interval '1 hour')`;

    return this.emailVerificationRepository.manager.transaction(async (manager) => {
      const saved: unknown[] = await manager.query(
        `INSERT INTO email_verifications AS v
           (email, code, expires_at, is_verified, attempts, codes_in_window, code_window_started_at)
         VALUES ($1, $2, $3, false, 0, 1, now())
         ON CONFLICT (email) DO UPDATE SET
           code = EXCLUDED.code,
           expires_at = EXCLUDED.expires_at,
           is_verified = false,
           attempts = 0,
           updated_at = now(),
           codes_in_window = CASE WHEN ${startsWindow} THEN 1 ELSE v.codes_in_window + 1 END,
           code_window_started_at =
             CASE WHEN ${startsWindow} THEN now() ELSE v.code_window_started_at END
         WHERE ${startsWindow} OR v.codes_in_window < $4
         RETURNING email`,
        [email, code, expiresAt, SECURITY.MAX_CODES_PER_EMAIL_PER_HOUR],
      );
      if (saved.length > 0) return null;

      // A validade ($2) segue o relógio do Node, como em verifyEmailCode, que a gravou assim
      const [state] = await manager.query(
        `SELECT expires_at > $2 AND attempts < $3 AS "lastCodeUsable",
           GREATEST(1, CEIL(EXTRACT(EPOCH FROM
             code_window_started_at + interval '1 hour' - now()) / 60))::int AS "waitMinutes"
         FROM email_verifications WHERE email = $1`,
        [email, new Date(), SECURITY.MAX_CODE_ATTEMPTS],
      );
      return state;
    });
  }

  /**
   * Valida o código de verificação de e-mail
   */
  async verifyEmailCode(email: string, code: string): Promise<{ verified: boolean }> {
    const sanitized = sanitizeUserData({ email });
    const where = { email: sanitized.email };

    // A tentativa é reservada no banco antes de comparar (ver checkResetCode)
    const claimed = await this.emailVerificationRepository.increment(
      { ...where, attempts: LessThan(SECURITY.MAX_CODE_ATTEMPTS) },
      'attempts',
      1,
    );
    const verification = await this.emailVerificationRepository.findOneBy(where);

    if (!verification) {
      throw new AppError('Nenhuma verificação pendente para este e-mail', HTTP_STATUS.NOT_FOUND);
    }

    if (!claimed.affected) {
      throw new AppError(
        'Muitas tentativas com este código. Peça um novo.',
        HTTP_STATUS.TOO_MANY_REQUESTS,
      );
    }

    if (!secureCompare(code, verification.code)) {
      throw new AppError('Código de verificação incorreto', HTTP_STATUS.BAD_REQUEST);
    }

    // Acerto não gasta tentativa
    await this.emailVerificationRepository.decrement(
      { ...where, attempts: MoreThan(0) },
      'attempts',
      1,
    );

    if (verification.expiresAt < new Date()) {
      throw new AppError('Este código já expirou. Peça um novo.', HTTP_STATUS.BAD_REQUEST);
    }

    await this.emailVerificationRepository.update(where, { isVerified: true });

    return { verified: true };
  }

  /**
   * Método privado para remover dados sensíveis do usuário
   * Previne exposição acidental de password_hash
   *
   * @param user - Entidade do usuário
   * @returns Dados do usuário sem informações sensíveis
   */
  private getSanitizedUserOutput(user: User): UserResponse {
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      isAdmin: user.isAdmin,
      document: user.document,
      phone: user.phone,
      acceptedTerms: user.acceptedTerms,
    };
  }

  constructor(@inject(EmailService) private emailService: EmailService) {}
}
