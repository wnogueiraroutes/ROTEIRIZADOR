-- =====================================================================
-- EVER | Sistema de Roteirização - Camada de LGPD / segurança
--
-- Rode DEPOIS de supabase/schema.sql (SQL Editor > New query > Run).
-- Pode ser executado de novo sem erro (idempotente).
--
-- O que cria:
--   1. aceites_privacidade  registro de quem tomou ciência da política e de qual versão
--   2. auditoria            trilha de quem fez o quê (sem copiar dados pessoais)
--   3. funções de direitos do titular (art. 18): buscar, exportar, anonimizar, excluir
--   4. manutencao_lgpd()    limpeza por prazo de retenção (lixeira, links, auditoria)
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Aceite da política de privacidade
-- ---------------------------------------------------------------------
create table if not exists public.aceites_privacidade (
  id        bigint generated always as identity primary key,
  user_id   uuid not null references auth.users (id) on delete cascade,
  versao    text not null,
  aceito_em timestamptz not null default now(),
  unique (user_id, versao)
);

-- ---------------------------------------------------------------------
-- 2. Auditoria (imutável pela API: só leitura para Admin)
-- ---------------------------------------------------------------------
create table if not exists public.auditoria (
  id       bigint generated always as identity primary key,
  em       timestamptz not null default now(),
  user_id  uuid,
  email    text,
  acao     text not null,       -- INSERT | UPDATE | DELETE | EXPORT | ANONIMIZAR | EXCLUIR | PURGE
  tabela   text not null,
  registro text,
  detalhes jsonb
);
create index if not exists auditoria_em_idx on public.auditoria (em desc);
create index if not exists auditoria_email_idx on public.auditoria (email);

-- Registra ações sensíveis SEM copiar o conteúdo das planilhas (minimização).
create or replace function public.auditar()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_reg text;
  v_det jsonb;
  v_row record;
begin
  if tg_op = 'DELETE' then
    v_row := old;
  else
    v_row := new;
  end if;

  if tg_table_name = 'estudos' then
    if tg_op = 'UPDATE' then
      -- Salvar o estudo atualiza a linha o tempo todo; só interessa mudança de cliente/nome/lixeira.
      if old.lixeira is not distinct from new.lixeira
         and old.cliente is not distinct from new.cliente
         and old.nome is not distinct from new.nome then
        return new;
      end if;
    end if;
    v_reg := v_row.id::text;
    v_det := jsonb_build_object('tipo', v_row.tipo, 'cliente', v_row.cliente,
                                'nome', v_row.nome, 'lixeira', v_row.lixeira);
  elsif tg_table_name = 'acessos' then
    v_reg := v_row.id::text;
    v_det := jsonb_build_object('email', v_row.email, 'perfil', v_row.perfil,
                                'ativo', v_row.ativo, 'cliente_restricao', v_row.cliente_restricao);
    if tg_op = 'UPDATE' then
      v_det := v_det || jsonb_build_object('perfil_anterior', old.perfil, 'ativo_anterior', old.ativo);
    end if;
  elsif tg_table_name = 'links_externos' then
    v_reg := v_row.id::text;
    v_det := jsonb_build_object('titulo', v_row.titulo, 'expira_em', v_row.expira_em);
  end if;

  insert into public.auditoria (user_id, email, acao, tabela, registro, detalhes)
  values (auth.uid(), auth.jwt() ->> 'email', tg_op, tg_table_name, v_reg, v_det);

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists auditar_estudos on public.estudos;
create trigger auditar_estudos after insert or update or delete on public.estudos
  for each row execute function public.auditar();

drop trigger if exists auditar_acessos on public.acessos;
create trigger auditar_acessos after insert or update or delete on public.acessos
  for each row execute function public.auditar();

drop trigger if exists auditar_links on public.links_externos;
create trigger auditar_links after insert or delete on public.links_externos
  for each row execute function public.auditar();

-- ---------------------------------------------------------------------
-- 3. Direitos do titular (LGPD art. 18) - somente Admin
-- ---------------------------------------------------------------------

-- 3.1 Usuários do sistema: exportar tudo que o sistema guarda sobre um e-mail.
create or replace function public.exportar_dados_titular(p_email text)
returns jsonb language plpgsql security definer set search_path = public, auth as $$
declare
  v_email text := lower(trim(p_email));
  v_uid uuid;
  v_result jsonb;
begin
  if not public.eh_admin() then
    raise exception 'Apenas administradores.';
  end if;

  select id into v_uid from auth.users where lower(email) = v_email;

  v_result := jsonb_build_object(
    'gerado_em', now(),
    'titular', v_email,
    'acesso', (select to_jsonb(a) - 'id' from public.acessos a where a.email = v_email),
    'aceites_privacidade',
      coalesce((select jsonb_agg(jsonb_build_object('versao', versao, 'aceito_em', aceito_em))
                from public.aceites_privacidade where user_id = v_uid), '[]'::jsonb),
    'ultimo_login', (select last_sign_in_at from auth.users where id = v_uid),
    'registro_de_acoes',
      coalesce((select jsonb_agg(jsonb_build_object('em', em, 'acao', acao, 'tabela', tabela, 'detalhes', detalhes)
                                 order by em desc)
                from public.auditoria where email = v_email), '[]'::jsonb)
  );

  insert into public.auditoria (user_id, email, acao, tabela, registro, detalhes)
  values (auth.uid(), auth.jwt() ->> 'email', 'EXPORT', 'acessos', v_email, null);

  return v_result;
end;
$$;

-- 3.2 Usuários do sistema: eliminar conta e acesso (a trilha de auditoria é mantida por obrigação legal/segurança).
create or replace function public.excluir_titular(p_acesso_id uuid)
returns void language plpgsql security definer set search_path = public, auth as $$
declare
  v_user uuid;
  v_email text;
begin
  if not public.eh_admin() then
    raise exception 'Apenas administradores.';
  end if;

  select user_id, email into v_user, v_email from public.acessos where id = p_acesso_id;
  if not found then
    raise exception 'Acesso nao encontrado.';
  end if;
  if v_user is not null and v_user = auth.uid() then
    raise exception 'Voce nao pode excluir o proprio acesso.';
  end if;

  delete from public.acessos where id = p_acesso_id;
  if v_user is not null then
    delete from auth.users where id = v_user;
  end if;

  insert into public.auditoria (user_id, email, acao, tabela, registro, detalhes)
  values (auth.uid(), auth.jwt() ->> 'email', 'EXCLUIR', 'acessos', v_email, null);
end;
$$;

-- 3.3 Colaboradores de campo (constam nos estudos): localizar por nome ou código.
create or replace function public.buscar_colaboradores(p_termo text)
returns table (
  id bigint, estudo_id bigint, estudo text, cliente text, tipo_estudo text,
  codigo text, nome text, uf text, cidade text, logradouro text, bairro text,
  latitude double precision, longitude double precision
) language plpgsql stable security definer set search_path = public as $$
begin
  if not public.eh_admin() then
    raise exception 'Apenas administradores.';
  end if;
  if length(trim(coalesce(p_termo, ''))) < 3 then
    raise exception 'Digite ao menos 3 caracteres.';
  end if;

  return query
    select c.id, c.estudo_id, e.nome, e.cliente, e.tipo,
           c.codigo, c.nome, c.uf, c.cidade, c.logradouro, c.bairro, c.latitude, c.longitude
    from public.colaboradores c
    join public.estudos e on e.id = c.estudo_id
    where c.nome ilike '%' || trim(p_termo) || '%' or c.codigo = trim(p_termo)
    order by e.id, c.posicao
    limit 500;
end;
$$;

-- 3.4 Colaboradores: anonimizar os registros escolhidos (remove nome, endereço e coordenadas).
create or replace function public.anonimizar_colaboradores(p_ids bigint[])
returns integer language plpgsql security definer set search_path = public as $$
declare v_total integer;
begin
  if not public.eh_admin() then
    raise exception 'Apenas administradores.';
  end if;

  update public.colaboradores
     set nome = 'ANONIMIZADO', logradouro = null, bairro = null,
         latitude = null, longitude = null, dados = '{}'::jsonb
   where id = any (p_ids);
  get diagnostics v_total = row_count;

  insert into public.auditoria (user_id, email, acao, tabela, registro, detalhes)
  values (auth.uid(), auth.jwt() ->> 'email', 'ANONIMIZAR', 'colaboradores', null,
          jsonb_build_object('registros', v_total));
  return v_total;
end;
$$;

-- ---------------------------------------------------------------------
-- 4. Retenção: limpeza por prazo (Admin roda pela tela de Acessos)
--    lixeira de estudos > N dias, links externos vencidos, auditoria > N meses
-- ---------------------------------------------------------------------
create or replace function public.manutencao_lgpd(p_dias_lixeira integer default 30, p_meses_auditoria integer default 12)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_estudos integer; v_links integer; v_audit integer;
begin
  if not public.eh_admin() then
    raise exception 'Apenas administradores.';
  end if;
  if p_dias_lixeira < 1 or p_meses_auditoria < 6 then
    raise exception 'Prazos minimos: 1 dia de lixeira e 6 meses de auditoria.';
  end if;

  with d as (
    delete from public.estudos
     where lixeira and lixeira_em < now() - make_interval(days => p_dias_lixeira)
    returning 1)
  select count(*) into v_estudos from d;

  with d as (delete from public.links_externos where expira_em < now() returning 1)
  select count(*) into v_links from d;

  with d as (
    delete from public.auditoria
     where em < now() - make_interval(months => p_meses_auditoria)
    returning 1)
  select count(*) into v_audit from d;

  -- Memória de trechos (supabase/mobilidade.sql): trechos de/para casa sem uso há mais que o prazo.
  if to_regclass('public.trechos_cache') is not null then
    execute 'delete from public.trechos_cache where residencial and atualizado_em < now() - make_interval(months => $1)'
      using p_meses_auditoria;
  end if;

  insert into public.auditoria (user_id, email, acao, tabela, registro, detalhes)
  values (auth.uid(), auth.jwt() ->> 'email', 'PURGE', 'manutencao', null,
          jsonb_build_object('estudos', v_estudos, 'links', v_links, 'auditoria', v_audit));

  return jsonb_build_object('estudos_apagados', v_estudos, 'links_apagados', v_links, 'auditoria_apagada', v_audit);
end;
$$;

-- ---------------------------------------------------------------------
-- 5. Permissões e RLS
-- ---------------------------------------------------------------------
grant select, insert on public.aceites_privacidade to authenticated;
grant select on public.auditoria to authenticated;

revoke all on function public.exportar_dados_titular(text)      from public, anon;
revoke all on function public.excluir_titular(uuid)             from public, anon;
revoke all on function public.buscar_colaboradores(text)        from public, anon;
revoke all on function public.anonimizar_colaboradores(bigint[]) from public, anon;
revoke all on function public.manutencao_lgpd(integer, integer) from public, anon;
grant execute on function public.exportar_dados_titular(text)      to authenticated;
grant execute on function public.excluir_titular(uuid)             to authenticated;
grant execute on function public.buscar_colaboradores(text)        to authenticated;
grant execute on function public.anonimizar_colaboradores(bigint[]) to authenticated;
grant execute on function public.manutencao_lgpd(integer, integer) to authenticated;

alter table public.aceites_privacidade enable row level security;
alter table public.auditoria           enable row level security;

drop policy if exists aceites_select on public.aceites_privacidade;
create policy aceites_select on public.aceites_privacidade for select to authenticated
  using (user_id = auth.uid() or public.eh_admin());
drop policy if exists aceites_insert on public.aceites_privacidade;
create policy aceites_insert on public.aceites_privacidade for insert to authenticated
  with check (user_id = auth.uid() and public.tem_acesso());

drop policy if exists auditoria_admin_select on public.auditoria;
create policy auditoria_admin_select on public.auditoria for select to authenticated
  using (public.eh_admin());
-- Sem políticas de insert/update/delete: a API não altera a auditoria; só as funções acima.
