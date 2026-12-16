-- =====================================================================
-- EVER | Mobilidade - memória de trechos (cache das consultas ao Google Routes)
--
-- Rode DEPOIS de schema.sql e lgpd.sql (SQL Editor > New query > Run).
-- Pode ser executado de novo sem erro (idempotente).
--
-- Cada linha é um trecho (origem -> destino, por modo) já consultado. A tela
-- Mobilidade procura aqui ANTES de chamar a API paga do Google.
--
-- LGPD: quando uma das pontas é a CASA de um colaborador, a linha NÃO guarda
-- as coordenadas (só o hash da chave e o resultado: linhas, tarifa, tempo,
-- distância). Trechos entre lojas guardam as coordenadas normalmente.
-- =====================================================================

create table if not exists public.trechos_cache (
  chave         text primary key,                      -- sha256 de modo|faixa|lat,lon origem|lat,lon destino
  modo          text not null check (modo in ('TRANSIT', 'TWO_WHEELER')),
  faixa_horaria text not null default '',              -- '' ou 'util-h06' / 'sab-h06' (opção "separar por horário")
  casas         smallint not null,                     -- casas decimais usadas na comparação
  residencial   boolean not null default false,        -- true = uma ponta é casa de colaborador
  origem_lat    double precision,
  origem_lon    double precision,
  destino_lat   double precision,
  destino_lon   double precision,
  resultado     jsonb not null,                        -- linhas, tarifa do Google, duração, distância
  criado_por    uuid default auth.uid(),
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint trechos_sem_coordenada_residencial check (
    not residencial
    or (origem_lat is null and origem_lon is null and destino_lat is null and destino_lon is null)
  )
);
create index if not exists trechos_cache_atualizado_idx on public.trechos_cache (atualizado_em);
create index if not exists trechos_cache_coords_idx
  on public.trechos_cache (modo, origem_lat, origem_lon, destino_lat, destino_lon);

alter table public.trechos_cache enable row level security;

grant select, insert, update, delete on public.trechos_cache to authenticated;

drop policy if exists trechos_select on public.trechos_cache;
create policy trechos_select on public.trechos_cache for select to authenticated
  using (public.tem_acesso());

drop policy if exists trechos_insert on public.trechos_cache;
create policy trechos_insert on public.trechos_cache for insert to authenticated
  with check (public.tem_acesso());

drop policy if exists trechos_update on public.trechos_cache;
create policy trechos_update on public.trechos_cache for update to authenticated
  using (public.tem_acesso()) with check (public.tem_acesso());

drop policy if exists trechos_admin_delete on public.trechos_cache;
create policy trechos_admin_delete on public.trechos_cache for delete to authenticated
  using (public.eh_admin());

-- ---------------------------------------------------------------------
-- Regras da memória: valem para todos, sem opção na tela. Uma linha só.
-- Para mudar, use o SQL Editor (ou o Table Editor) do Supabase.
--
-- Quando as tarifas de transporte forem reajustadas, rode:
--   update public.configuracoes_mobilidade set tarifas_atualizadas_em = now() where id = 1;
-- ---------------------------------------------------------------------
create table if not exists public.configuracoes_mobilidade (
  id                     smallint primary key default 1 check (id = 1),
  usar_memoria           boolean not null default true,   -- sempre o banco antes da API
  casas_decimais         smallint not null default 3 check (casas_decimais between 3 and 7), -- 3 = 5 primeiros dígitos (~110 m)
  validade_dias          integer not null default 365 check (validade_dias >= 0),            -- 0 = não vence
  separar_por_horario    boolean not null default false,  -- horário de partida (VT) não diferencia trechos
  tarifas_atualizadas_em timestamptz                      -- tarifa do Google salva antes disso é reconsultada
);
insert into public.configuracoes_mobilidade (id) values (1) on conflict (id) do nothing;

alter table public.configuracoes_mobilidade enable row level security;

grant select, insert, update on public.configuracoes_mobilidade to authenticated;

drop policy if exists config_mob_select on public.configuracoes_mobilidade;
create policy config_mob_select on public.configuracoes_mobilidade for select to authenticated
  using (public.tem_acesso());

drop policy if exists config_mob_admin_insert on public.configuracoes_mobilidade;
create policy config_mob_admin_insert on public.configuracoes_mobilidade for insert to authenticated
  with check (public.eh_admin());

drop policy if exists config_mob_admin_update on public.configuracoes_mobilidade;
create policy config_mob_admin_update on public.configuracoes_mobilidade for update to authenticated
  using (public.eh_admin()) with check (public.eh_admin());
