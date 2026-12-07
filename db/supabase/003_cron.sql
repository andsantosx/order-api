-- Executar como postgres. Agenda os 3 jobs (a cada 30 min) chamando a API por HTTP.
-- URL e segredos ficam em order_internal.cron_settings (gravados via psql a partir do
-- Keychain, nunca neste arquivo): api_base_url, cron_secret e, só em prévia, vercel_bypass.
-- pg_net não faz retentativa; pg_cron não sobrepõe execuções do mesmo job, e cada job leva
-- milissegundos, então não há duas chamadas do mesmo job ao mesmo tempo.
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

SET ROLE order_api;
CREATE TABLE IF NOT EXISTS order_internal.cron_settings (
  key text PRIMARY KEY CHECK (key IN ('api_base_url', 'cron_secret', 'vercel_bypass')),
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE order_internal.cron_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON order_internal.cron_settings FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA order_internal TO postgres;
GRANT SELECT ON order_internal.cron_settings TO postgres;
CREATE POLICY cron_settings_postgres_read ON order_internal.cron_settings FOR SELECT TO postgres USING (true);
RESET ROLE;

CREATE OR REPLACE FUNCTION order_internal.dispatch_job(p_job text)
RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $fn$
DECLARE v_base text; v_secret text; v_bypass text; v_headers jsonb;
BEGIN
  IF p_job NOT IN ('order-expiration', 'cart-abandonment', 'checkout-abandonment') THEN
    RAISE EXCEPTION 'job desconhecido: %', p_job;
  END IF;
  SELECT value INTO v_base FROM order_internal.cron_settings WHERE key = 'api_base_url';
  SELECT value INTO v_secret FROM order_internal.cron_settings WHERE key = 'cron_secret';
  SELECT value INTO v_bypass FROM order_internal.cron_settings WHERE key = 'vercel_bypass';
  IF v_base IS NULL OR v_secret IS NULL THEN
    RAISE NOTICE 'order cron sem configuração; job % ignorado', p_job;
    RETURN NULL;
  END IF;
  v_headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_secret);
  IF v_bypass IS NOT NULL THEN
    v_headers := v_headers || jsonb_build_object('x-vercel-protection-bypass', v_bypass);
  END IF;
  RETURN net.http_post(url := v_base || '/api/internal/jobs/' || p_job, body := '{}'::jsonb,
                       headers := v_headers, timeout_milliseconds := 60000);
END;
$fn$;
REVOKE ALL ON FUNCTION order_internal.dispatch_job(text) FROM PUBLIC, anon, authenticated, order_api;

SELECT cron.schedule('order-expiration', '*/30 * * * *', $$select order_internal.dispatch_job('order-expiration')$$);
SELECT cron.schedule('cart-abandonment', '*/30 * * * *', $$select order_internal.dispatch_job('cart-abandonment')$$);
SELECT cron.schedule('checkout-abandonment', '*/30 * * * *', $$select order_internal.dispatch_job('checkout-abandonment')$$);
