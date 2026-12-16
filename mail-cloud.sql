-- Run only in a dedicated Mail MCP project, once. Register a single OAuth client.
begin;
create schema mail_private;
revoke all on schema mail_private from public, anon, authenticated;
create table mail_private.config (
  singleton boolean primary key default true check(singleton),
  client_id uuid not null, resource text not null check(resource like 'https://%/api/cloud')
);
create table mail_private.links (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  sealed text not null check(length(sealed) between 40 and 4096),
  generation uuid not null default gen_random_uuid()
);
alter table mail_private.links enable row level security;
alter table mail_private.config enable row level security;
revoke all on all tables in schema mail_private from public, anon, authenticated;

-- Grant only the designated client a purpose-specific audience and mailbox version.
create function public.mail_claims(event jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  c jsonb := event->'claims';
  cfg mail_private.config;
  gen uuid;
begin
  select * into cfg from mail_private.config where singleton;
  if cfg.client_id::text = coalesce(event->>'client_id', c->>'client_id') then
    select generation into gen from mail_private.links where owner_id = (event->>'user_id')::uuid;
    if gen is not null then
      c := c || jsonb_build_object('aud',cfg.resource,'client_id',cfg.client_id,
        'mail_grant',gen,'mail_access','folders');
    end if;
  end if;
  return jsonb_build_object('claims',c);
end $$;
revoke all on function public.mail_claims(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.mail_claims(jsonb) to supabase_auth_admin;

create function public.mail_link(p_owner uuid, p_action text, p_value text)
returns text language plpgsql security definer set search_path = '' as $$
declare result text;
begin
  case p_action
    when 'create' then
      insert into mail_private.links(owner_id,sealed) values(p_owner,p_value);
      return 'ok';
    when 'remove' then
      delete from mail_private.links where owner_id=p_owner;
      return 'ok';
    when 'status' then
      return case when exists(select 1 from mail_private.links where owner_id=p_owner)
        then 'linked' else 'empty' end;
    when 'read' then
      select sealed into result from mail_private.links
        where owner_id=p_owner and generation=p_value::uuid;
      return result;
    else raise exception 'unsupported operation';
  end case;
end $$;
revoke all on function public.mail_link(uuid,text,text) from public, anon, authenticated;
grant execute on function public.mail_link(uuid,text,text) to service_role;
commit;
