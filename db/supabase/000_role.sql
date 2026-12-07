-- Executar como postgres (SQL Editor/MCP). A senha NUNCA entra aqui em texto:
-- gere-a localmente e informe só o verificador SCRAM (hash) no lugar de <SCRAM_VERIFIER>.
CREATE ROLE order_api LOGIN NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 40
  PASSWORD '<SCRAM_VERIFIER>';
GRANT order_api TO postgres;
GRANT USAGE, CREATE ON SCHEMA public TO order_api;
GRANT USAGE ON SCHEMA extensions TO order_api;
ALTER ROLE order_api SET search_path = public, extensions;
ALTER ROLE order_api SET statement_timeout = '30s';
-- order_internal é do postgres: o pg_cron roda como postgres e order_api não pode tocar nele.
CREATE SCHEMA IF NOT EXISTS order_internal;
REVOKE ALL ON SCHEMA order_internal FROM PUBLIC, order_api;
