describe('logger', () => {
  const original = { ...process.env };

  afterEach(() => {
    process.env = { ...original };
  });

  const fileTransports = (vercel?: string) => {
    process.env.NODE_ENV = 'development';
    if (vercel) process.env.VERCEL = vercel;
    else delete process.env.VERCEL;

    let count = 0;
    jest.isolateModules(() => {
      const logger = jest.requireActual('../../config/logger').default;
      count = logger.transports.filter(
        (transport: object) => transport.constructor.name === 'File',
      ).length;
      logger.close();
    });
    return count;
  };

  it('não grava arquivo na Vercel (sistema de arquivos somente leitura)', () => {
    expect(fileTransports('1')).toBe(0);
  });

  it('continua gravando arquivo no desenvolvimento local', () => {
    expect(fileTransports()).toBe(2);
  });
});
