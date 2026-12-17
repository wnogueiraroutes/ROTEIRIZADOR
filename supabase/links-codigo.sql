-- =====================================================================
-- EVER - Link externo com código de acesso separado
--
-- Rode UMA vez no SQL Editor do Supabase, DEPOIS de schema.sql e lgpd.sql
-- e ANTES de publicar a nova versão do site.
--
-- O que muda:
--   * o link (mapa.html?linkId=...) deixa de levar o token; quem abre precisa
--     digitar um CÓDIGO enviado por outro canal (formato XXXX-XXXX-XXXX-XXXX);
--   * o código não fica gravado: só uma impressão digital (SHA-256) dele;
--     ele aparece uma única vez, quando o link é gerado;
--   * 5 códigos errados bloqueiam o link por 15 minutos;
--   * links já criados continuam abrindo pelo endereço antigo até expirarem.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- 1. Colunas novas; o token em texto vira impressão digital e a coluna antiga é removida.
alter table public.links_externos add column if not exists token_hash text;
alter table public.links_externos add column if not exists tentativas integer not null default 0;
alter table public.links_externos add column if not exists bloqueado_ate timestamptz;

do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'links_externos' and column_name = 'token') then
    update public.links_externos
       set token_hash = encode(extensions.digest(token, 'sha256'), 'hex')
     where token_hash is null;
    alter table public.links_externos drop column token;
  end if;
end $$;

alter table public.links_externos alter column token_hash set not null;

-- 2. Código em formato único: só letras e números, maiúsculas.
create or replace function public.normalizar_codigo(p_codigo text)
returns text language sql immutable as $$
  select upper(regexp_replace(coalesce(p_codigo, ''), '[^A-Za-z0-9]', '', 'g'));
$$;

-- 3. Criar link: gera o código, guarda só a impressão digital e devolve o código uma vez.
create or replace function public.criar_link_externo(p_snapshot jsonb, p_dias integer default 7, p_titulo text default null)
returns table (link_id uuid, token text, expira_em timestamptz)
language plpgsql security definer set search_path = public, extensions as $$
#variable_conflict use_column
declare
  v_dias   integer := least(greatest(coalesce(p_dias, 7), 1), 90);
  v_bruto  text := upper(encode(extensions.gen_random_bytes(8), 'hex'));
  v_codigo text := substr(v_bruto, 1, 4) || '-' || substr(v_bruto, 5, 4) || '-' ||
                   substr(v_bruto, 9, 4) || '-' || substr(v_bruto, 13, 4);
  v_id     uuid;
  v_exp    timestamptz;
begin
  if not public.tem_acesso() then
    raise exception 'Sem acesso.';
  end if;

  insert into public.links_externos (snapshot, titulo, expira_em, token_hash)
  values (p_snapshot, p_titulo, now() + make_interval(days => v_dias),
          encode(extensions.digest(public.normalizar_codigo(v_codigo), 'sha256'), 'hex'))
  returning id, expira_em into v_id, v_exp;

  return query select v_id, v_codigo, v_exp;
end;
$$;

-- 4. Abrir link (sem login): link válido + código certo. Erros de código voltam
--    como { "erro": ... } (e não como exceção) para a contagem de tentativas ser gravada.
create or replace function public.obter_link_externo(p_id uuid, p_token text)
returns jsonb language plpgsql volatile security definer set search_path = public, extensions as $$
declare
  r       public.links_externos;
  v_bruto text := encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex');
  v_norma text := encode(extensions.digest(public.normalizar_codigo(p_token), 'sha256'), 'hex');
  v_falhas integer;
begin
  select * into r from public.links_externos where id = p_id;
  if not found then
    raise exception 'LINK_NAO_ENCONTRADO';
  end if;
  if r.expira_em < now() then
    raise exception 'LINK_EXPIRADO';
  end if;

  if r.bloqueado_ate is not null and r.bloqueado_ate > now() then
    return jsonb_build_object('erro', 'LINK_BLOQUEADO',
                              'minutos', greatest(1, ceil(extract(epoch from (r.bloqueado_ate - now())) / 60)::integer));
  end if;

  -- o código novo é comparado já normalizado; links antigos guardam o token como veio.
  if r.token_hash = v_norma or r.token_hash = v_bruto then
    if r.tentativas > 0 or r.bloqueado_ate is not null then
      update public.links_externos set tentativas = 0, bloqueado_ate = null where id = r.id;
    end if;
    return jsonb_build_object('snapshot', r.snapshot, 'expira_em', r.expira_em);
  end if;

  v_falhas := r.tentativas + 1;
  if v_falhas >= 5 then
    update public.links_externos set tentativas = 0, bloqueado_ate = now() + interval '15 minutes' where id = r.id;
    return jsonb_build_object('erro', 'LINK_BLOQUEADO', 'minutos', 15);
  end if;

  update public.links_externos set tentativas = v_falhas where id = r.id;
  return jsonb_build_object('erro', 'CODIGO_INVALIDO', 'restantes', 5 - v_falhas);
end;
$$;

revoke all on function public.criar_link_externo(jsonb, integer, text) from public, anon;
grant execute on function public.criar_link_externo(jsonb, integer, text) to authenticated;
grant execute on function public.obter_link_externo(uuid, text) to anon, authenticated;
