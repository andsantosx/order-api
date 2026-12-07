-- Executar como postgres, numa transação só:
--   psql -v ON_ERROR_STOP=1 --single-transaction -f db/supabase/003_cron.sql
-- Prepara o agendador (extensões, configuração e a função que chama a API por HTTP). Seguro para
-- reaplicar: NÃO cria nem religa job. O agendamento fica no 004_cron_schedule.sql, rodado só na virada.
-- URL e segredos ficam em order_internal.cron_settings, gravados COMO postgres via psql a partir do
-- Keychain (nunca neste arquivo, nunca com permissão temporária ao order_api): api_base_url,
-- cron_secret e, só em prévia, vercel_bypass.
-- A chamada usa a extensão http (síncrona, na própria sessão do pg_cron). NÃO usar pg_net: ele dá
-- a PUBLIC todos os privilégios nas tabelas da fila, e um gatilho criado pelo order_api nelas roda
-- como postgres (relatório de segurança de 2026-12-07, achado 7). O REVOKE não tem efeito na Supabase.
-- A http não faz retentativa; o pg_cron não sobrepõe execuções do mesmo job. Sem configuração, sem
-- resposta em 60 s ou com resposta fora de 2xx, a execução fica como "failed" em cron.job_run_details.
CREATE EXTENSION IF NOT EXISTS pg_cron;
DROP EXTENSION IF EXISTS pg_net;
CREATE EXTENSION IF NOT EXISTS http WITH SCHEMA extensions;

CREATE TABLE IF NOT EXISTS order_internal.cron_settings (
  key text PRIMARY KEY CHECK (key IN ('api_base_url', 'cron_secret', 'vercel_bypass')),
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE order_internal.cron_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON order_internal.cron_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON order_internal.cron_settings FROM order_api;

-- Devolve o status HTTP da API. Mantém o tipo bigint da versão anterior (CREATE OR REPLACE).
CREATE OR REPLACE FUNCTION order_internal.dispatch_job(p_job text)
RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $fn$
DECLARE
  v_base text; v_secret text; v_bypass text;
  v_headers extensions.http_header[];
  v_status integer;
BEGIN
  IF p_job NOT IN ('order-expiration', 'cart-abandonment', 'checkout-abandonment') THEN
    RAISE EXCEPTION 'job desconhecido: %', p_job;
  END IF;
  SELECT value INTO v_base FROM order_internal.cron_settings WHERE key = 'api_base_url';
  SELECT value INTO v_secret FROM order_internal.cron_settings WHERE key = 'cron_secret';
  SELECT value INTO v_bypass FROM order_internal.cron_settings WHERE key = 'vercel_bypass';
  IF v_base IS NULL OR v_secret IS NULL THEN
    -- Falha visível: configuração apagada ou tabela ilegível não pode passar por sucesso.
    RAISE EXCEPTION 'order cron sem configuração (api_base_url/cron_secret); job % não chamado', p_job;
  END IF;
  v_headers := ARRAY[extensions.http_header('Authorization', 'Bearer ' || v_secret)];
  IF v_bypass IS NOT NULL THEN
    v_headers := v_headers || extensions.http_header('x-vercel-protection-bypass', v_bypass);
  END IF;
  -- Só nesta transação: 60 s, o mesmo teto da função na Vercel (o padrão da extensão é 5 s).
  PERFORM pg_catalog.set_config('http.timeout_msec', '60000', true);
  SELECT r.status INTO v_status
    FROM extensions.http(ROW('POST', v_base || '/api/internal/jobs/' || p_job, v_headers,
                             'application/json', '{}')::extensions.http_request) AS r;
  IF v_status IS NULL OR v_status NOT BETWEEN 200 AND 299 THEN
    -- Sem URL nem cabeçalho na mensagem: ela vai para cron.job_run_details.
    RAISE EXCEPTION 'order cron: job % respondeu HTTP %', p_job, coalesce(v_status::text, 'sem status');
  END IF;
  RETURN v_status;
END;
$fn$;
REVOKE ALL ON FUNCTION order_internal.dispatch_job(text) FROM PUBLIC, anon, authenticated, order_api;
