import fs from 'fs';
import path from 'path';

// Resolve igual a partir de src/ (ts-node, jest) e de dist/ (build)
const SUPABASE_CA_PATH = path.join(__dirname, '..', '..', 'certs', 'supabase-prod-ca-2021.crt');

const SERVERLESS_POOL_MAX = 3;

interface ConnectionConfig {
  NODE_ENV: 'development' | 'production' | 'test';
  DB_SSL: boolean;
  DB_POOL_MAX?: number;
  isServerless: boolean;
}

/**
 * Opções de conexão que mudam conforme o ambiente (servidor tradicional ou função serverless).
 */
export function buildConnectionOptions(config: ConnectionConfig) {
  const { NODE_ENV, DB_SSL, DB_POOL_MAX, isServerless } = config;
  // Falhar ao subir é melhor do que mandar a senha do banco em claro pela internet
  if (isServerless && !DB_SSL) {
    throw new Error('Na Vercel a conexão com o banco exige DB_SSL=true');
  }
  const isManagedDatabase = DB_SSL || isServerless;

  return {
    ssl: DB_SSL
      ? { ca: fs.readFileSync(SUPABASE_CA_PATH, 'utf8'), rejectUnauthorized: true }
      : false,
    // Banco gerenciado nunca tem o esquema alterado pela aplicação em tempo de execução
    synchronize: NODE_ENV === 'development' && !isManagedDatabase,
    // Na Vercel as migrations rodam por CLI, nunca no cold start
    migrationsRun: NODE_ENV === 'production' && !isServerless,
    installExtensions: !isManagedDatabase,
    extra: isServerless
      ? {
          max: DB_POOL_MAX ?? SERVERLESS_POOL_MAX,
          idleTimeoutMillis: 5000,
          connectionTimeoutMillis: 10000,
        }
      : undefined,
  };
}
