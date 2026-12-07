import { TestDataSource } from '../test-data-source';
jest.mock('../../data-source', () => ({
  AppDataSource: TestDataSource,
}));

import request from 'supertest';
import app from '../../app';
import { EmailService } from '../../api/services/EmailService';
import { EmailVerification } from '../../api/entities/EmailVerification';
import { User } from '../../api/entities/User';

const LOGIN_MESSAGE = 'Muitas tentativas de login. Tente novamente em 15 minutos.';
const NEUTRAL_MESSAGE = 'Muitas tentativas. Aguarde alguns minutos e tente de novo.';

const CODE_ROUTES = [
  'forgot-password',
  'verify-code',
  'reset-password',
  'email-status',
  'request-verification',
  'verify-email-code',
];

describe('limites por IP das rotas de autenticação', () => {
  let ip = 0;
  let client: string;
  let sent: string[];
  let seq = 0;

  // Cada teste usa um IP próprio, para um balde não interferir no outro
  const post = (route: string, body: object = {}) =>
    request(app).post(`/api/auth/${route}`).set('X-Forwarded-For', client).send(body);

  const newEmail = () => `limiteip${++seq}@example.com`;

  const wrongLogin = () => post('login', { email: 'ninguem@example.com', password: 'Errada123!' });

  beforeEach(() => {
    client = `203.0.113.${++ip}`;
    sent = [];
    jest
      .spyOn(EmailService.prototype, 'sendEmailVerificationEmail')
      .mockImplementation(async (_to, code) => {
        sent.push(code);
      });
  });

  afterEach(() => jest.restoreAllMocks());

  it('o login continua limitado a 5 falhas', async () => {
    for (let i = 0; i < 5; i++) expect((await wrongLogin()).status).toBe(401);

    const res = await wrongLogin();

    expect(res.status).toBe(429);
    expect(res.body).toEqual({ status: 'error', message: LOGIN_MESSAGE });
  });

  it('5 logins errados não bloqueiam a recuperação de senha nem o pedido de código', async () => {
    for (let i = 0; i < 5; i++) await wrongLogin();
    expect((await wrongLogin()).status).toBe(429);

    const forgot = await post('forgot-password', {
      email: newEmail(),
      recaptchaToken: 'token-de-teste',
    });
    const verification = await post('request-verification', { email: newEmail() });

    expect(forgot.status).toBe(200);
    expect(verification.status).toBe(200);
  });

  it('depois de 5 códigos errados ainda dá para pedir um código novo', async () => {
    const email = newEmail();
    await post('request-verification', { email });
    const wrong = sent[0] === '111111' ? '222222' : '111111';
    for (let i = 0; i < 5; i++) {
      expect((await post('verify-email-code', { email, code: wrong })).status).toBe(400);
    }

    const res = await post('request-verification', { email });

    expect(res.status).toBe(200);
    expect(sent).toHaveLength(2);
  });

  it('as 6 rotas de código dividem um balde de 10 falhas, com mensagem neutra', async () => {
    // Corpo vazio falha na validação e conta como tentativa
    for (let i = 0; i < 10; i++) expect((await post('verify-code')).status).toBe(400);

    for (const route of CODE_ROUTES) {
      const res = await post(route);

      expect(res.status).toBe(429);
      expect(res.body).toEqual({ status: 'error', message: NEUTRAL_MESSAGE });
    }
    // O balde do login é outro
    expect((await wrongLogin()).status).toBe(401);
  });

  const forgotPassword = (email: string) =>
    post('forgot-password', { email, recaptchaToken: 'token-de-teste' });

  it('forgot-password responde igual com envio, no limite e sem conta', async () => {
    const send = jest
      .spyOn(EmailService.prototype, 'sendPasswordResetEmail')
      .mockResolvedValue(undefined);
    const email = newEmail();
    await TestDataSource.getRepository(User).save({ name: 'Teste', email, passwordHash: 'x' });

    const first = await forgotPassword(email);
    for (let i = 1; i < 5; i++) await forgotPassword(email);
    const overLimit = await forgotPassword(email);
    const unknown = await forgotPassword(newEmail());

    expect(send).toHaveBeenCalledTimes(5);
    for (const res of [overLimit, unknown]) {
      expect(res.status).toBe(first.status);
      expect(res.body).toEqual(first.body);
    }
    expect(first.status).toBe(200);
  });

  it('pedidos de código bem-sucedidos também contam: 10 por IP', async () => {
    for (let i = 0; i < 9; i++) {
      expect((await post('request-verification', { email: newEmail() })).status).toBe(200);
    }
    expect((await forgotPassword(newEmail())).status).toBe(200);

    for (const res of [
      await post('request-verification', { email: newEmail() }),
      await forgotPassword(newEmail()),
    ]) {
      expect(res.status).toBe(429);
      expect(res.body).toEqual({ status: 'error', message: NEUTRAL_MESSAGE });
    }
    // Digitar o código recebido e fazer login seguem liberados
    expect((await post('verify-code')).status).toBe(400);
    expect((await wrongLogin()).status).toBe(401);
  });

  describe('429 do limite por e-mail', () => {
    const repository = () => TestDataSource.getRepository(EmailVerification);

    // Esgota os códigos da hora e deixa a janela com 20 minutos de idade, pelo relógio do banco
    const exhaust = async () => {
      const email = newEmail();
      for (let i = 0; i < 5; i++) await post('request-verification', { email });
      await repository().query(
        `UPDATE email_verifications
         SET code_window_started_at = now() - interval '20 minutes' WHERE email = $1`,
        [email],
      );
      return email;
    };

    const expectWait = (res: request.Response) => {
      expect(res.status).toBe(429);
      expect(res.body).toEqual({
        status: 'error',
        message: 'Limite de códigos atingido para este e-mail. Tente de novo em 40 minutos.',
      });
    };

    it('leva o code VERIFICATION_CODE_LIMIT quando o último código ainda serve', async () => {
      const email = await exhaust();
      await repository().update({ email }, { attempts: 4 });

      const res = await post('request-verification', { email });

      expect(res.status).toBe(429);
      expect(res.body).toEqual({
        status: 'error',
        message:
          'Muitos códigos pedidos para este e-mail. Use o último recebido ou tente em 1 hora.',
        code: 'VERIFICATION_CODE_LIMIT',
      });
    });

    it('sem code e com os minutos quando o último código venceu', async () => {
      const email = await exhaust();
      await repository().update({ email }, { expiresAt: new Date(Date.now() - 1000) });

      expectWait(await post('request-verification', { email }));
    });

    it('sem code e com os minutos quando o último código não tem mais tentativas', async () => {
      const email = await exhaust();
      await repository().update({ email }, { attempts: 5 });

      expectWait(await post('request-verification', { email }));
    });
  });
});
