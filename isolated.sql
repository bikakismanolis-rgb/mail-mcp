-- Dedicated runtime. Password and login are provisioned separately.
create role mail_mcp_runtime nologin noinherit nosuperuser nocreatedb nocreaterole
  noreplication nobypassrls connection limit 6;
alter role mail_mcp_runtime set search_path = pg_catalog;
alter role mail_mcp_runtime set statement_timeout = '5s';
create schema mail_mcp;
revoke all on schema mail_mcp from public, anon, authenticated, service_role;
grant usage on schema mail_mcp to mail_mcp_runtime;

create table mail_mcp.grants (
  owner_hash text primary key check(length(owner_hash)=64),
  box text not null check(length(box) between 40 and 4096),
  code_hash text unique, challenge text, code_until timestamptz,
  access_hash text unique, access_until timestamptz,
  refresh_hash text unique, expires timestamptz not null
);
create table mail_mcp.limits (
  bucket text primary key, attempts int not null, until_at timestamptz not null
);
alter table mail_mcp.grants enable row level security;
alter table mail_mcp.limits enable row level security;
revoke all on all tables in schema mail_mcp from public, anon, authenticated, service_role, mail_mcp_runtime;

create function mail_mcp.run(op text, p jsonb) returns text
language plpgsql security definer set search_path = pg_catalog as $$
declare answer text; n int;
begin
  case op
    when 'limit' then
      delete from mail_mcp.limits where until_at <= now();
      delete from mail_mcp.grants where expires <= now();
      insert into mail_mcp.limits values (p->>'bucket',1,now()+interval '10 minutes')
        on conflict(bucket) do update set attempts=mail_mcp.limits.attempts+1
        returning attempts into n;
      return case when n<=5 then 'ok' else 'slow' end;
    when 'grant' then
      insert into mail_mcp.grants(owner_hash,box,code_hash,challenge,code_until,expires)
      values(p->>'owner',p->>'box',p->>'code',p->>'challenge',now()+interval '2 minutes',now()+interval '2 minutes')
      on conflict(owner_hash) do update set box=excluded.box,code_hash=excluded.code_hash,
        challenge=excluded.challenge,code_until=excluded.code_until,expires=excluded.expires,
        access_hash=null,access_until=null,refresh_hash=null;
      return 'ok';
    when 'code','refresh' then
      update mail_mcp.grants set code_hash=null,challenge=null,code_until=null,
        access_hash=p->>'access',access_until=now()+interval '10 minutes',refresh_hash=p->>'refresh',
        expires=case when op='code' then now()+interval '30 days' else expires end
      where expires>now() and ((op='code' and code_hash=p->>'old' and code_until>now()
        and challenge=p->>'challenge') or (op='refresh' and refresh_hash=p->>'old'))
      returning 'ok' into answer;
    when 'read' then
      select jsonb_build_object('owner',owner_hash,'box',box)::text into answer
      from mail_mcp.grants where access_hash=p->>'hash' and access_until>now() and expires>now();
    when 'revoke' then
      delete from mail_mcp.grants where access_hash=p->>'hash' or refresh_hash=p->>'hash';
      return 'ok';
    when 'unlink' then
      delete from mail_mcp.grants where owner_hash=p->>'owner';
      return 'ok';
    else raise exception 'invalid action';
  end case;
  return answer;
end $$;
revoke all on function mail_mcp.run(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function mail_mcp.run(text,jsonb) to mail_mcp_runtime;
