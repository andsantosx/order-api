-- Executar como postgres, UMA vez, só no passo "religar os jobs" da virada, depois de:
--   1) cron_settings com a URL e o segredo de produção (sem vercel_bypass);
--   2) select order_internal.dispatch_job('order-expiration') devolvendo 200;
--   3) zero pedido antigo que o job de expiração pegaria.
-- Cria os 3 jobs (a cada 30 min) só se ainda não existirem. NÃO religa job pausado: para isso use
--   select cron.alter_job(jobid, active := true) from cron.job where jobname = '<job>';
-- Não reaplicar à toa: job removido com cron.unschedule volta ATIVO por este arquivo.
SELECT cron.schedule(j, '*/30 * * * *', format('select order_internal.dispatch_job(%L)', j))
  FROM unnest(ARRAY['order-expiration', 'cart-abandonment', 'checkout-abandonment']) AS j
 WHERE NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = j);
