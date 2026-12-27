import { EmailService } from '../../api/services/EmailService';

const ATTACK = '<img src=x onerror=alert(1)>';
const ESCAPED = '&lt;img src=x onerror=alert(1)&gt;';

describe('e-mail com dados de produto', () => {
  const sent: string[] = [];
  const service = new EmailService();
  Object.assign(service, {
    mailjet: {
      post: () => ({
        request: async (body: { Messages: { HTMLPart: string }[] }) => {
          sent.push(body.Messages[0].HTMLPart);
          return { body: { Messages: [{ To: [{ MessageID: '1' }] }] }, response: { status: 200 } };
        },
      }),
    },
  });

  beforeEach(() => (sent.length = 0));

  it('escapa o nome e a personalização dos itens do pedido', async () => {
    await service.sendOrderConfirmation(
      'teste@example.com',
      'Cliente Teste',
      '00000000-0000-0000-0000-000000000000',
      10000,
      undefined,
      [{ product: { name: ATTACK }, quantity: 1, unitPrice: 10000, customName: ATTACK }],
    );

    expect(sent[0]).not.toContain(ATTACK);
    expect(sent[0].split(ESCAPED)).toHaveLength(3);
  });

  it('mostra a cor do item, escapada, e não mostra linha de cor quando não há', async () => {
    const item = { product: { name: 'Camisa' }, quantity: 1, unitPrice: 10000 };

    await service.sendOrderConfirmation(
      'teste@example.com',
      'Cliente Teste',
      '00000000-0000-0000-0000-000000000000',
      20000,
      undefined,
      [
        { ...item, color: 'Azul Marinho' },
        { ...item, color: ATTACK },
        { ...item, color: null },
      ],
    );

    expect(sent[0]).toContain('Cor: Azul Marinho');
    expect(sent[0]).toContain(`Cor: ${ESCAPED}`);
    expect(sent[0]).not.toContain(ATTACK);
    expect(sent[0].split('Cor: ')).toHaveLength(3);
  });

  it('escapa o nome no aviso de produto novo', async () => {
    await service.sendNewProductEmail('teste@example.com', 'Cliente Teste', ATTACK, '/shop');

    expect(sent[0]).not.toContain(ATTACK);
    expect(sent[0]).toContain(ESCAPED);
  });
});
