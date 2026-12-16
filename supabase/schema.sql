-- =====================================================================
-- EVER | Sistema de Roteirização - Esquema do banco (Supabase / Postgres)
--
-- COMO APLICAR: Supabase > SQL Editor > New query > cole este arquivo
-- inteiro > Run. Pode ser executado de novo sem erro (idempotente).
--
-- DEPOIS de rodar, cadastre o PRIMEIRO administrador (veja o final do
-- arquivo) e só então crie a conta dele em login.html > "Primeiro acesso".
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Acessos (quem pode entrar e com qual perfil)
-- ---------------------------------------------------------------------
create table if not exists public.acessos (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid unique references auth.users (id) on delete set null,
  email             text not null unique check (email = lower(email)),
  nome              text not null,
  perfil            text not null default 'Analistas / BKO'
                    check (perfil in ('Admin','Analistas / BKO','Coordenadores','BI','Comercial','Testes')),
  grupo             text,
  cliente_restricao text,           -- vazio = todos os clientes
  limite_semanal    integer check (limite_semanal is null or limite_semanal >= 0),
  ativo             boolean not null default true,
  criado_em         timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 2. Clientes digitados pelo usuário (lista extra do menu Clientes)
-- ---------------------------------------------------------------------
create table if not exists public.clientes (
  nome      text primary key,
  criado_em timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 3. Estudos (Operacional, Comercial, Downtrade e Vendas)
--    tipo = 'Operacional' | 'Comercial' | 'Downtrade' | 'Vendas'
--    dados = parâmetros e resultados (setores, premissas, roteirização...)
-- ---------------------------------------------------------------------
create table if not exists public.estudos (
  id            bigint generated always as identity primary key,
  tipo          text not null,
  cliente       text,
  nome          text,
  arquivo       text,
  colunas       jsonb,
  mapa_colunas  jsonb,                      -- uso interno do app (ordem/tipos das colunas)
  dados         jsonb not null default '{}'::jsonb,
  total_pdvs    integer not null default 0,
  total_colabs  integer not null default 0,
  lixeira       boolean not null default false,
  lixeira_em    timestamptz,
  criado_por    uuid default auth.uid(),
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index if not exists estudos_tipo_idx on public.estudos (tipo, lixeira);
create index if not exists estudos_cliente_idx on public.estudos (cliente);

-- ---------------------------------------------------------------------
-- 4. Pontos de venda (1 linha por loja) - colunas principais editáveis
--    direto no Table Editor; o que sobra da planilha fica em "dados".
-- ---------------------------------------------------------------------
create table if not exists public.pdvs (
  id               bigint generated always as identity primary key,
  estudo_id        bigint not null references public.estudos (id) on delete cascade,
  posicao          integer not null,
  codigo_pdv       text,
  uf               text,
  cidade           text,
  setor            text,
  cnpj             text,
  rede             text,
  nome_pdv         text,
  priorizacao      text,
  cluster          text,
  frequencia       double precision,
  deslocamento     double precision,
  tempo_visita     double precision,
  endereco         text,
  latitude         double precision,
  longitude        double precision,
  setor_sistema    double precision,
  tipo_contratacao text,
  modal            text,
  raio             double precision,
  dados            jsonb not null default '{}'::jsonb,
  unique (estudo_id, posicao)
);

-- ---------------------------------------------------------------------
-- 5. Colaboradores de cada estudo
-- ---------------------------------------------------------------------
create table if not exists public.colaboradores (
  id         bigint generated always as identity primary key,
  estudo_id  bigint not null references public.estudos (id) on delete cascade,
  posicao    integer not null,
  codigo     text,
  nome       text,
  uf         text,
  cidade     text,
  logradouro text,
  bairro     text,
  contrato   text,
  modal      text,
  latitude   double precision,
  longitude  double precision,
  dados      jsonb not null default '{}'::jsonb,
  unique (estudo_id, posicao)
);

-- ---------------------------------------------------------------------
-- 6. Links externos somente-leitura (substituem o servidor Node)
-- ---------------------------------------------------------------------
create table if not exists public.links_externos (
  id         uuid primary key default gen_random_uuid(),
  token      text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  snapshot   jsonb not null,
  titulo     text,
  criado_por uuid default auth.uid(),
  criado_em  timestamptz not null default now(),
  expira_em  timestamptz not null
);

-- ---------------------------------------------------------------------
-- 7. Funções auxiliares (SECURITY DEFINER para não recursar nas políticas)
-- ---------------------------------------------------------------------
create or replace function public.tem_acesso()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.acessos where user_id = auth.uid() and ativo);
$$;

create or replace function public.eh_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.acessos where user_id = auth.uid() and ativo and perfil = 'Admin');
$$;

-- Admin e quem não tem restrição enxergam tudo; os demais, só o cliente da restrição.
create or replace function public.pode_ver_cliente(p_cliente text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.acessos a
    where a.user_id = auth.uid() and a.ativo
      and (a.perfil = 'Admin'
           or coalesce(a.cliente_restricao, '') = ''
           or a.cliente_restricao = p_cliente)
  );
$$;

-- ---------------------------------------------------------------------
-- 8. Só e-mails cadastrados em "acessos" conseguem criar conta
-- ---------------------------------------------------------------------
create or replace function public.bloquear_cadastro_nao_autorizado()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.acessos where lower(email) = lower(new.email) and ativo) then
    raise exception 'E-mail nao autorizado. Peca ao administrador para cadastrar o seu acesso.';
  end if;
  return new;
end;
$$;

create or replace function public.vincular_acesso()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.acessos set user_id = new.id where lower(email) = lower(new.email);
  return new;
end;
$$;

drop trigger if exists bloquear_cadastro on auth.users;
create trigger bloquear_cadastro before insert on auth.users
  for each row execute function public.bloquear_cadastro_nao_autorizado();

drop trigger if exists vincular_acesso_trg on auth.users;
create trigger vincular_acesso_trg after insert on auth.users
  for each row execute function public.vincular_acesso();

-- ---------------------------------------------------------------------
-- 9. Limite semanal de estudos por usuário (Admin e vazio = ilimitado)
-- ---------------------------------------------------------------------
create or replace function public.checar_limite_semanal()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_limite integer; v_perfil text; v_total integer;
begin
  select limite_semanal, perfil into v_limite, v_perfil
    from public.acessos where user_id = auth.uid() and ativo;
  if v_limite is null or v_perfil = 'Admin' then
    return new;
  end if;
  select count(*) into v_total from public.estudos
    where criado_por = auth.uid() and criado_em > now() - interval '7 days';
  if v_total >= v_limite then
    raise exception 'Limite de % estudo(s) por semana atingido.', v_limite;
  end if;
  return new;
end;
$$;

drop trigger if exists limite_semanal_trg on public.estudos;
create trigger limite_semanal_trg before insert on public.estudos
  for each row execute function public.checar_limite_semanal();

-- ---------------------------------------------------------------------
-- 10. RPCs
-- ---------------------------------------------------------------------

-- Lista de acessos para a tela de administração, com o último login.
create or replace function public.listar_acessos()
returns table (
  id uuid, user_id uuid, email text, nome text, perfil text, grupo text,
  cliente_restricao text, limite_semanal integer, ativo boolean,
  criado_em timestamptz, ultimo_login timestamptz
) language plpgsql stable security definer set search_path = public, auth as $$
begin
  if not public.eh_admin() then
    raise exception 'Apenas administradores.';
  end if;
  return query
    select a.id, a.user_id, a.email, a.nome, a.perfil, a.grupo, a.cliente_restricao,
           a.limite_semanal, a.ativo, a.criado_em, u.last_sign_in_at
    from public.acessos a
    left join auth.users u on u.id = a.user_id
    order by a.criado_em desc;
end;
$$;

-- Cria um link externo; devolve id, token e validade.
create or replace function public.criar_link_externo(p_snapshot jsonb, p_dias integer default 7, p_titulo text default null)
returns table (link_id uuid, token text, expira_em timestamptz)
language plpgsql security definer set search_path = public as $$
declare v_dias integer := least(greatest(coalesce(p_dias, 7), 1), 90);
begin
  if not public.tem_acesso() then
    raise exception 'Sem acesso.';
  end if;
  return query
    insert into public.links_externos (snapshot, titulo, expira_em)
    values (p_snapshot, p_titulo, now() + make_interval(days => v_dias))
    returning links_externos.id, links_externos.token, links_externos.expira_em;
end;
$$;

-- Leitura pública (sem login) de um link: exige id + token válidos e não expirados.
create or replace function public.obter_link_externo(p_id uuid, p_token text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r public.links_externos;
begin
  select * into r from public.links_externos where id = p_id;
  if not found then
    raise exception 'LINK_NAO_ENCONTRADO';
  end if;
  if r.token is distinct from p_token then
    raise exception 'LINK_INVALIDO';
  end if;
  if r.expira_em < now() then
    raise exception 'LINK_EXPIRADO';
  end if;
  return jsonb_build_object('snapshot', r.snapshot, 'expira_em', r.expira_em);
end;
$$;

revoke all on function public.criar_link_externo(jsonb, integer, text) from public, anon;
grant execute on function public.criar_link_externo(jsonb, integer, text) to authenticated;
revoke all on function public.listar_acessos() from public, anon;
grant execute on function public.listar_acessos() to authenticated;
grant execute on function public.obter_link_externo(uuid, text) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 10b. Permissões de acesso à API (projetos novos não liberam sozinhos).
--      O que cada pessoa pode ver/alterar continua sendo decidido pelo RLS abaixo.
-- ---------------------------------------------------------------------
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
grant execute on all functions in schema public to authenticated;
-- anon (sem login) só pode abrir um link externo, via esta função:
grant execute on function public.obter_link_externo(uuid, text) to anon;

-- ---------------------------------------------------------------------
-- 11. Row Level Security
-- ---------------------------------------------------------------------
alter table public.acessos        enable row level security;
alter table public.clientes       enable row level security;
alter table public.estudos        enable row level security;
alter table public.pdvs           enable row level security;
alter table public.colaboradores  enable row level security;
alter table public.links_externos enable row level security;

-- acessos: cada um lê o próprio; admin lê e altera tudo
drop policy if exists acessos_select on public.acessos;
create policy acessos_select on public.acessos for select to authenticated
  using (user_id = auth.uid() or public.eh_admin());
drop policy if exists acessos_admin_insert on public.acessos;
create policy acessos_admin_insert on public.acessos for insert to authenticated
  with check (public.eh_admin());
drop policy if exists acessos_admin_update on public.acessos;
create policy acessos_admin_update on public.acessos for update to authenticated
  using (public.eh_admin()) with check (public.eh_admin());
drop policy if exists acessos_admin_delete on public.acessos;
create policy acessos_admin_delete on public.acessos for delete to authenticated
  using (public.eh_admin());

-- clientes
drop policy if exists clientes_select on public.clientes;
create policy clientes_select on public.clientes for select to authenticated using (public.tem_acesso());
drop policy if exists clientes_insert on public.clientes;
create policy clientes_insert on public.clientes for insert to authenticated with check (public.tem_acesso());
drop policy if exists clientes_admin_all on public.clientes;
create policy clientes_admin_all on public.clientes for all to authenticated
  using (public.eh_admin()) with check (public.eh_admin());

-- estudos (respeitam a restrição de cliente do acesso)
drop policy if exists estudos_all on public.estudos;
create policy estudos_all on public.estudos for all to authenticated
  using (public.pode_ver_cliente(cliente)) with check (public.pode_ver_cliente(cliente));

-- pdvs e colaboradores herdam a visibilidade do estudo
drop policy if exists pdvs_all on public.pdvs;
create policy pdvs_all on public.pdvs for all to authenticated
  using (exists (select 1 from public.estudos e where e.id = estudo_id))
  with check (exists (select 1 from public.estudos e where e.id = estudo_id));

drop policy if exists colaboradores_all on public.colaboradores;
create policy colaboradores_all on public.colaboradores for all to authenticated
  using (exists (select 1 from public.estudos e where e.id = estudo_id))
  with check (exists (select 1 from public.estudos e where e.id = estudo_id));

-- links externos: só admin e o criador listam/revogam (o público usa a RPC)
drop policy if exists links_select on public.links_externos;
create policy links_select on public.links_externos for select to authenticated
  using (criado_por = auth.uid() or public.eh_admin());
drop policy if exists links_delete on public.links_externos;
create policy links_delete on public.links_externos for delete to authenticated
  using (criado_por = auth.uid() or public.eh_admin());

-- ---------------------------------------------------------------------
-- 12. PRIMEIRO ADMINISTRADOR  (edite o e-mail e rode UMA vez)
--     Depois abra login.html > "Primeiro acesso" com este mesmo e-mail.
-- ---------------------------------------------------------------------
-- insert into public.acessos (email, nome, perfil)
-- values ('SEU_EMAIL_AQUI', 'SEU NOME', 'Admin')
-- on conflict do nothing;
