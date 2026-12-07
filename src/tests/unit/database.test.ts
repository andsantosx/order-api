import fs from 'fs';
import path from 'path';
import { buildConnectionOptions } from '../../config/database';

const CA_PATH = path.join(__dirname, '..', '..', '..', 'certs', 'supabase-prod-ca-2021.crt');

const base = { NODE_ENV: 'production' as const, DB_SSL: false, isServerless: false };
const serverless = { ...base, DB_SSL: true, isServerless: true };

describe('buildConnectionOptions', () => {
  it('não usa SSL quando DB_SSL é false', () => {
    expect(buildConnectionOptions(base).ssl).toBe(false);
  });

  it('com DB_SSL valida o certificado contra o CA do Supabase', () => {
    expect(buildConnectionOptions({ ...base, DB_SSL: true }).ssl).toEqual({
      ca: fs.readFileSync(CA_PATH, 'utf8'),
      rejectUnauthorized: true,
    });
  });

  it('na Vercel se recusa a conectar sem SSL', () => {
    expect(() => buildConnectionOptions({ ...base, isServerless: true })).toThrow('DB_SSL=true');
  });

  it('no modo servidor em produção mantém migrationsRun e o pool padrão', () => {
    const options = buildConnectionOptions(base);

    expect(options.migrationsRun).toBe(true);
    expect(options.extra).toBeUndefined();
  });

  it('na Vercel não roda migrations nem sincroniza o esquema', () => {
    for (const NODE_ENV of ['production', 'development'] as const) {
      const options = buildConnectionOptions({ ...serverless, NODE_ENV });

      expect(options.migrationsRun).toBe(false);
      expect(options.synchronize).toBe(false);
    }
  });

  it('na Vercel usa pool pequeno com ociosidade curta', () => {
    expect(buildConnectionOptions(serverless).extra).toEqual({
      max: 3,
      idleTimeoutMillis: 5000,
      connectionTimeoutMillis: 10000,
    });
  });

  it('respeita DB_POOL_MAX na Vercel', () => {
    const options = buildConnectionOptions({ ...serverless, DB_POOL_MAX: 1 });

    expect(options.extra).toMatchObject({ max: 1 });
  });

  it('nunca sincroniza o esquema de um banco com SSL (gerenciado)', () => {
    const options = buildConnectionOptions({ ...base, NODE_ENV: 'development', DB_SSL: true });

    expect(options.synchronize).toBe(false);
  });

  it('em desenvolvimento local continua sincronizando', () => {
    expect(buildConnectionOptions({ ...base, NODE_ENV: 'development' }).synchronize).toBe(true);
  });
});
