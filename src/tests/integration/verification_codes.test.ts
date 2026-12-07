import { TestDataSource } from '../test-data-source';
jest.mock('../../data-source', () => ({
  AppDataSource: TestDataSource,
}));

import crypto from 'crypto';
import { container } from 'tsyringe';
import { UserService } from '../../api/services/UserService';
import { EmailService } from '../../api/services/EmailService';
import { User } from '../../api/entities/User';
import { EmailVerification } from '../../api/entities/EmailVerification';
import { Password } from '../../api/domain/value-objects/Password';

const NEW_PASSWORD = new Password('NovaSenha123!');

describe('códigos de 6 dígitos', () => {
  let service: UserService;
  let sent: string[];
  let seq = 0;

  const wrong = (code: string) => (code === '111111' ? '222222' : '111111');

  const fail = async (attempt: () => Promise<unknown>, times: number) => {
    for (let i = 0; i < times; i++) await expect(attempt()).rejects.toThrow();
  };

  beforeAll(() => {
    const emails = container.resolve(EmailService);
    jest.spyOn(emails, 'sendEmailVerificationEmail').mockImplementation(async (_to, code) => {
      sent.push(code);
    });
    jest.spyOn(emails, 'sendPasswordResetEmail').mockImplementation(async (_to, _name, code) => {
      sent.push(code);
    });
    container.registerInstance(EmailService, emails);
    service = container.resolve(UserService);
  });

  beforeEach(() => (sent = []));

  describe('verificação de e-mail', () => {
    const request = async (email = `verifica${++seq}@example.com`) => {
      await service.requestEmailVerification(email);
      return { email, code: sent[sent.length - 1] };
    };

    it('ainda aceita o código certo depois de 4 erros', async () => {
      const { email, code } = await request();
      await fail(() => service.verifyEmailCode(email, wrong(code)), 4);

      await expect(service.verifyEmailCode(email, code)).resolves.toEqual({ verified: true });
    });

    it('depois de 5 erros recusa até o código certo', async () => {
      const { email, code } = await request();
      await fail(() => service.verifyEmailCode(email, wrong(code)), 5);

      await expect(service.verifyEmailCode(email, code)).rejects.toMatchObject({
        statusCode: 429,
      });
      const saved = await TestDataSource.getRepository(EmailVerification).findOneByOrFail({
        email,
      });
      expect(saved.isVerified).toBe(false);
    });

    it('um código novo zera o contador', async () => {
      const first = await request();
      await fail(() => service.verifyEmailCode(first.email, wrong(first.code)), 5);

      const { code } = await request(first.email);

      await expect(service.verifyEmailCode(first.email, code)).resolves.toEqual({
        verified: true,
      });
    });

    it('o contador não fica negativo se um código novo o zerar no meio do acerto', async () => {
      const { email, code } = await request();
      const repository = TestDataSource.getRepository(EmailVerification);
      const find = repository.findOneBy.bind(repository);
      const spy = jest.spyOn(repository, 'findOneBy').mockImplementationOnce(async (where) => {
        await repository.update({ email }, { attempts: 0 });
        return find(where);
      });

      await service.verifyEmailCode(email, code);
      spy.mockRestore();

      expect((await repository.findOneByOrFail({ email })).attempts).toBe(0);
    });

    it('tentativas simultâneas não passam do limite', async () => {
      const { email, code } = await request();

      await Promise.allSettled(
        Array.from({ length: 20 }, () => service.verifyEmailCode(email, wrong(code))),
      );

      const [row] = await TestDataSource.query(
        'SELECT attempts FROM email_verifications WHERE email = $1',
        [email],
      );
      expect(row.attempts).toBe(5);
    });
  });

  describe('limite de códigos por e-mail', () => {
    const repository = () => TestDataSource.getRepository(EmailVerification);
    const ask = (email: string) => service.requestEmailVerification(email);
    const askTimes = async (email: string, times: number) => {
      for (let i = 0; i < times; i++) await ask(email);
    };

    it('o 6º pedido na mesma hora recebe 429, sem trocar o código nem enviar e-mail', async () => {
      const email = `limite${++seq}@example.com`;
      await askTimes(email, 5);
      const lastCode = sent[4];

      await expect(ask(email)).rejects.toMatchObject({ statusCode: 429 });

      expect(sent).toHaveLength(5);
      await expect(service.verifyEmailCode(email, lastCode)).resolves.toEqual({ verified: true });
    });

    it('o limite de um e-mail não afeta outro', async () => {
      const email = `limite${++seq}@example.com`;
      await askTimes(email, 5);

      await expect(ask(`outro${++seq}@example.com`)).resolves.toBeUndefined();
    });

    // Envelhece a janela pelo relógio do banco, que pode ter fuso diferente do processo
    const ageWindow = (email: string, minutes: number) =>
      repository().query(
        `UPDATE email_verifications
         SET code_window_started_at = now() - make_interval(mins => $2) WHERE email = $1`,
        [email, minutes],
      );

    it('meia hora depois o limite continua valendo', async () => {
      const email = `limite${++seq}@example.com`;
      await askTimes(email, 5);
      await ageWindow(email, 30);

      await expect(ask(email)).rejects.toMatchObject({ statusCode: 429 });
    });

    it('depois de uma hora o e-mail volta a receber 5 códigos', async () => {
      const email = `limite${++seq}@example.com`;
      await askTimes(email, 5);
      await ageWindow(email, 61);

      await askTimes(email, 5);

      expect(sent).toHaveLength(10);
      await expect(ask(email)).rejects.toMatchObject({ statusCode: 429 });
    });

    it('pedidos simultâneos não passam do limite', async () => {
      const email = `limite${++seq}@example.com`;

      const results = await Promise.allSettled(Array.from({ length: 20 }, () => ask(email)));

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(5);
      expect(sent).toHaveLength(5);
    });
  });

  describe('recuperação de senha', () => {
    const request = async (email?: string) => {
      if (!email) {
        email = `senha${++seq}@example.com`;
        await TestDataSource.getRepository(User).save({
          name: 'Teste',
          email,
          passwordHash: 'hash-ficticio',
        });
      }
      await service.forgotPassword(email);
      return { email, code: sent[sent.length - 1] };
    };

    it('depois de 5 erros recusa até o código certo, nas duas rotas', async () => {
      const { email, code } = await request();
      await fail(() => service.verifyCode(email, wrong(code)), 3);
      await fail(() => service.resetPassword(email, wrong(code), NEW_PASSWORD), 2);

      await expect(service.verifyCode(email, code)).rejects.toThrow('Código inválido');
      await expect(service.resetPassword(email, code, NEW_PASSWORD)).rejects.toThrow(
        'Código inválido',
      );
    });

    it('acertos não gastam tentativas', async () => {
      const { email, code } = await request();
      await fail(() => service.verifyCode(email, wrong(code)), 4);

      await expect(service.verifyCode(email, code)).resolves.toBe(true);
      await expect(service.resetPassword(email, code, NEW_PASSWORD)).resolves.toBeUndefined();
    });

    it('um código novo zera o contador', async () => {
      const first = await request();
      await fail(() => service.verifyCode(first.email, wrong(first.code)), 5);

      const { code } = await request(first.email);

      await expect(service.verifyCode(first.email, code)).resolves.toBe(true);
    });

    it('duas trocas simultâneas com o mesmo código: só uma vence', async () => {
      const { email, code } = await request();

      const results = await Promise.allSettled([
        service.resetPassword(email, code, NEW_PASSWORD),
        service.resetPassword(email, code, NEW_PASSWORD),
      ]);

      expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    });

    describe('limite de 5 códigos por hora', () => {
      const state = async (email: string) => {
        const [row] = await TestDataSource.query(
          `SELECT reset_password_code AS code, reset_password_attempts AS attempts
           FROM users WHERE email = $1`,
          [email],
        );
        return row;
      };

      // Envelhece a janela pelo relógio do banco
      const ageWindow = (email: string, minutes: number) =>
        TestDataSource.query(
          `UPDATE users SET reset_code_window_started_at = now() - make_interval(mins => $2)
           WHERE email = $1`,
          [email, minutes],
        );

      const exhaust = async () => {
        const { email } = await request();
        for (let i = 1; i < 5; i++) await request(email);
        return email;
      };

      it('o 6º pedido responde igual, sem trocar código, zerar tentativas ou enviar', async () => {
        const email = await exhaust();
        const code = sent[sent.length - 1];
        await fail(() => service.verifyCode(email, wrong(code)), 3);
        const before = await state(email);
        const startedAt = process.hrtime.bigint();

        await expect(service.forgotPassword(email)).resolves.toBeUndefined();

        // Mesma espera de quando o e-mail não tem conta, para o tempo não denunciar o limite
        expect(Number(process.hrtime.bigint() - startedAt) / 1e6).toBeGreaterThanOrEqual(450);
        expect(await state(email)).toEqual(before);
        expect(before).toEqual({ code, attempts: 3 });
        expect(sent).toHaveLength(5);
      });

      it('meia hora depois o limite continua valendo', async () => {
        const email = await exhaust();
        await ageWindow(email, 30);

        await service.forgotPassword(email);

        expect(sent).toHaveLength(5);
      });

      it('depois de uma hora volta a enviar', async () => {
        const email = await exhaust();
        await ageWindow(email, 61);

        const { code } = await request(email);

        expect(sent).toHaveLength(6);
        await expect(service.verifyCode(email, code)).resolves.toBe(true);
      });

      it('pedidos simultâneos não passam do limite', async () => {
        const { email } = await request();

        await Promise.all(Array.from({ length: 20 }, () => service.forgotPassword(email)));

        expect(sent).toHaveLength(5);
      });
    });

    it('o código não vale mais depois de trocar a senha', async () => {
      const { email, code } = await request();
      await service.resetPassword(email, code, NEW_PASSWORD);

      await expect(service.resetPassword(email, code, NEW_PASSWORD)).rejects.toThrow(
        'Código inválido',
      );
    });
  });

  it('gera os códigos com crypto.randomInt', async () => {
    const randomInt = jest.spyOn(crypto, 'randomInt');

    await service.requestEmailVerification(`aleatorio${++seq}@example.com`);

    expect(randomInt).toHaveBeenCalledWith(100000, 1000000);
    expect(sent[0]).toMatch(/^\d{6}$/);
    randomInt.mockRestore();
  });
});
