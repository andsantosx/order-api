import { normalizeColors, resolveProductColor } from '../../utils/colors';

describe('cores do produto', () => {
  it('normalizeColors apara, junta espaços, descarta vazio e repetido sem diferenciar maiúscula', () => {
    expect(
      normalizeColors([' Preto ', 'PRETO', '', '  ', 'Azul   Marinho', 'azul marinho']),
    ).toEqual(['Preto', 'Azul Marinho']);
    expect(normalizeColors(undefined)).toEqual([]);
  });

  describe('resolveProductColor', () => {
    it('produto sem cores ignora a cor enviada', () => {
      expect(resolveProductColor([], 'Preto')).toBeNull();
      expect(resolveProductColor(undefined, undefined)).toBeNull();
    });

    it('produto com cores devolve o nome do produto', () => {
      expect(resolveProductColor(['Azul Marinho'], ' azul  MARINHO ')).toBe('Azul Marinho');
    });

    it('cor ausente ou fora da lista dá undefined', () => {
      expect(resolveProductColor(['Preto'], undefined)).toBeUndefined();
      expect(resolveProductColor(['Preto'], null)).toBeUndefined();
      expect(resolveProductColor(['Preto'], '  ')).toBeUndefined();
      expect(resolveProductColor(['Preto'], 'Vermelho')).toBeUndefined();
    });
  });
});
