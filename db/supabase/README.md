# Banco da Order no Supabase (projeto `order`, us-east-1)

Banco novo e vazio (sem dados do Railway). As 24 migrations do TypeORM supõem tabelas
já existentes, então um banco do zero é montado assim:

1. `000_role.sql` (como postgres): cria o papel `order_api`, dono das tabelas.
2. `001_baseline.sql` (como `order_api`, via pooler): esquema igual às entidades,
   status/tamanhos-base e as 24 migrations marcadas como aplicadas.
   Gerado com `schema:sync` + seeds e conferido com `schema:log` = sem diferença.
3. `002_hardening.sql` (como postgres): RLS ligado e nenhum acesso para `anon`/`authenticated`.
4. `003_cron.sql` (como postgres): agendamento dos 3 jobs de 30 min (pg_cron + extensão http; pg_net não pode ficar instalado: ver o cabeçalho do arquivo).

Migrations novas continuam pelo TypeORM (`npm run migration:run`), fora do cold start.

Conexão da API: pooler `aws-2-us-east-1.pooler.supabase.com`, porta 6543 (transação),
usuário `order_api.uehvcdujgqsbaifixxmi`, SSL `verify-full` com `certs/supabase-prod-ca-2021.crt`.
