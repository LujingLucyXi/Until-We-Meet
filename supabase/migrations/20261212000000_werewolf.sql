-- Glomere Werewolf: private, server-authoritative game state.
-- Apply with Supabase SQL editor or `supabase db push` after linking the project.
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.werewolf_rooms (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  status text not null default 'lobby' check (status in ('lobby','playing','finished')),
  phase text not null default 'lobby',
  day integer not null default 0,
  host_id uuid not null,
  max_players integer not null default 12 check (max_players between 6 and 12),
  public_state jsonb not null default '{}'::jsonb,
  winner text check (winner in ('town','werewolves')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.werewolf_players (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.werewolf_rooms(id) on delete cascade,
  token_hash text not null,
  nickname text not null check (char_length(nickname) between 1 and 24),
  seat integer not null,
  ready boolean not null default false,
  alive boolean not null default true,
  joined_at timestamptz not null default now(),
  unique(room_id, seat), unique(room_id, id)
);
create table if not exists public.werewolf_roles (
  room_id uuid not null references public.werewolf_rooms(id) on delete cascade,
  player_id uuid not null references public.werewolf_players(id) on delete cascade,
  role text not null check (role in ('werewolf','seer','witch','villager')),
  witch_heal_used boolean not null default false,
  witch_poison_used boolean not null default false,
  primary key(room_id, player_id)
);
create table if not exists public.werewolf_actions (
  room_id uuid not null references public.werewolf_rooms(id) on delete cascade,
  day integer not null,
  phase text not null,
  player_id uuid not null references public.werewolf_players(id) on delete cascade,
  action text not null,
  target_id uuid,
  result jsonb,
  primary key(room_id, day, phase, player_id)
);
create table if not exists public.werewolf_messages (
  id bigint generated always as identity primary key,
  room_id uuid not null references public.werewolf_rooms(id) on delete cascade,
  player_id uuid not null references public.werewolf_players(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 500),
  created_at timestamptz not null default now()
);

alter table public.werewolf_rooms enable row level security;
alter table public.werewolf_players enable row level security;
alter table public.werewolf_roles enable row level security;
alter table public.werewolf_actions enable row level security;
alter table public.werewolf_messages enable row level security;
revoke all on public.werewolf_rooms, public.werewolf_players, public.werewolf_roles, public.werewolf_actions, public.werewolf_messages from anon, authenticated;
revoke all on sequence public.werewolf_messages_id_seq from anon, authenticated;

create or replace function public.werewolf_create_room(p_nickname text, p_token text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public, extensions as $$
declare r public.werewolf_rooms; p public.werewolf_players; c text;
begin
  if length(trim(coalesce(p_nickname,''))) not between 1 and 24 or length(coalesce(p_token,'')) < 32 then raise exception 'nickname or session invalid'; end if;
  loop c := upper(substr(encode(extensions.gen_random_bytes(8),'hex'),1,4)); exit when not exists(select 1 from public.werewolf_rooms where code=c); end loop;
  insert into public.werewolf_rooms(code,host_id) values(c,gen_random_uuid()) returning * into r;
  insert into public.werewolf_players(id,room_id,token_hash,nickname,seat) values(r.host_id,r.id,encode(extensions.digest(p_token,'sha256'),'hex'),trim(p_nickname),1) returning * into p;
  return jsonb_build_object('roomId',r.id,'code',r.code,'playerId',p.id);
end $$;

create or replace function public.werewolf_join_room(p_code text,p_nickname text,p_token text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public, extensions as $$
declare r public.werewolf_rooms; p public.werewolf_players; n int;
begin
  if length(trim(coalesce(p_nickname,''))) not between 1 and 24 or length(coalesce(p_token,'')) < 32 then raise exception 'nickname or session invalid'; end if;
  select * into r from public.werewolf_rooms where code=upper(trim(p_code)) for update;
  if not found or r.status <> 'lobby' then raise exception 'room is unavailable'; end if;
  select count(*) into n from public.werewolf_players where room_id=r.id;
  if n >= r.max_players then raise exception 'room is full'; end if;
  insert into public.werewolf_players(room_id,token_hash,nickname,seat) values(r.id,encode(extensions.digest(p_token,'sha256'),'hex'),trim(p_nickname),n+1) returning * into p;
  return jsonb_build_object('roomId',r.id,'code',r.code,'playerId',p.id);
end $$;

create or replace function public.werewolf_get_state(p_room_id uuid,p_token text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public, extensions as $$
declare r public.werewolf_rooms; me public.werewolf_players; my_role text; players jsonb; private jsonb := '{}'::jsonb; votes int; living int;
begin
  select * into r from public.werewolf_rooms where id=p_room_id;
  if not found then raise exception 'room not found'; end if;
  select * into me from public.werewolf_players where room_id=r.id and token_hash=encode(extensions.digest(coalesce(p_token,''),'sha256'),'hex');
  if not found then raise exception 'session not authorized'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.nickname,'seat',p.seat,'ready',p.ready,'alive',p.alive) order by p.seat),'[]'::jsonb) into players from public.werewolf_players p where p.room_id=r.id;
  select role into my_role from public.werewolf_roles where room_id=r.id and player_id=me.id;
  select count(*) into living from public.werewolf_players where room_id=r.id and alive;
  if r.status='playing' then
    select count(*) into votes from public.werewolf_actions where room_id=r.id and day=r.day and phase=r.phase;
    private := jsonb_build_object('role',my_role,'submitted',exists(select 1 from public.werewolf_actions where room_id=r.id and day=r.day and phase=r.phase and player_id=me.id));
    if my_role='werewolf' then private := private || jsonb_build_object('pack',coalesce((select jsonb_agg(player_id) from public.werewolf_roles where room_id=r.id and role='werewolf'),'[]'::jsonb)); end if;
    if my_role='seer' then private := private || jsonb_build_object('lastVision',(select result from public.werewolf_actions where room_id=r.id and player_id=me.id and phase='seer' order by day desc limit 1)); end if;
  if my_role='witch' then private := private || (select jsonb_build_object('healUsed',witch_heal_used,'poisonUsed',witch_poison_used) from public.werewolf_roles where room_id=r.id and player_id=me.id) || jsonb_build_object('nightTarget',(select target_id from public.werewolf_actions where room_id=r.id and day=r.day and phase='wolves' group by target_id order by count(*) desc,target_id limit 1)); end if;
  elsif r.status='finished' then
    private := jsonb_build_object('role',my_role,'allRoles',(select coalesce(jsonb_agg(jsonb_build_object('playerId',player_id,'role',role)),'[]'::jsonb) from public.werewolf_roles where room_id=r.id));
  else private := jsonb_build_object('role',null); end if;
  return jsonb_build_object('room',jsonb_build_object('id',r.id,'code',r.code,'status',r.status,'phase',r.phase,'day',r.day,'hostId',r.host_id,'winner',r.winner,'maxPlayers',r.max_players,'publicState',r.public_state,'actionCount',votes,'livingCount',living),
    'me',jsonb_build_object('id',me.id,'name',me.nickname,'alive',me.alive,'ready',me.ready),'players',players,'private',private,
    'messages',(select coalesce(jsonb_agg(jsonb_build_object('name',p.nickname,'body',m.body,'at',m.created_at) order by m.id),'[]'::jsonb) from public.werewolf_messages m join public.werewolf_players p on p.id=m.player_id where m.room_id=r.id and m.id > greatest(0,coalesce((select max(id)-80 from public.werewolf_messages where room_id=r.id),0))));
end $$;

-- Internal transition helper. It is only invoked from the locked action RPC.
create or replace function public.werewolf_resolve_night(p_room_id uuid,p_day integer)
returns void language plpgsql security definer set search_path = pg_catalog, public, extensions as $$
declare wolf_target uuid; poison_target uuid; killed uuid[] := '{}'::uuid[]; saved boolean; wolf_count int; town_count int; win text;
begin
  select target_id into wolf_target from public.werewolf_actions where room_id=p_room_id and day=p_day and phase='wolves' group by target_id order by count(*) desc,target_id limit 1;
  select target_id into poison_target from public.werewolf_actions where room_id=p_room_id and day=p_day and phase='witch' and action='poison' limit 1;
  saved := exists(select 1 from public.werewolf_actions where room_id=p_room_id and day=p_day and phase='witch' and action='heal' and target_id=wolf_target);
  if wolf_target is not null and not saved then killed:=array_append(killed,wolf_target); end if;
  if poison_target is not null then killed:=array_append(killed,poison_target); end if;
  update public.werewolf_players set alive=false where id=any(killed);
  select count(*) filter(where rr.role='werewolf'),count(*) filter(where rr.role<>'werewolf') into wolf_count,town_count from public.werewolf_players p join public.werewolf_roles rr on rr.room_id=p.room_id and rr.player_id=p.id where p.room_id=p_room_id and p.alive;
  win:=case when wolf_count=0 then 'town' when wolf_count>=town_count then 'werewolves' else null end;
  update public.werewolf_rooms set phase=case when win is null then 'discussion' else 'finished' end,status=case when win is null then 'playing' else 'finished' end,winner=win,public_state=jsonb_set(public_state,'{events}',coalesce(public_state->'events','[]'::jsonb)||jsonb_build_array(jsonb_build_object('type','night','day',p_day,'deaths',to_jsonb(killed),'message',case when cardinality(killed)=0 then 'quiet' else 'nightfall' end)),true),updated_at=now() where id=p_room_id;
end $$;

create or replace function public.werewolf_act(p_room_id uuid,p_token text,p_action text,p_target_id uuid default null,p_body text default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public, extensions as $$
declare r public.werewolf_rooms; me public.werewolf_players; target public.werewolf_players; role_name text; n int; wolves int; town int; vote_count int; vote_target uuid; killed uuid[] := '{}'::uuid[]; wolf_target uuid; poison_target uuid; saved boolean; winner_name text;
begin
  select * into r from public.werewolf_rooms where id=p_room_id for update;
  if not found then raise exception 'room not found'; end if;
  select * into me from public.werewolf_players where room_id=r.id and token_hash=encode(extensions.digest(coalesce(p_token,''),'sha256'),'hex');
  if not found then raise exception 'session not authorized'; end if;
  select role into role_name from public.werewolf_roles where room_id=r.id and player_id=me.id;
  if p_action='ready' then
    if r.status <> 'lobby' then raise exception 'lobby is closed'; end if;
    update public.werewolf_players set ready=not ready where id=me.id;
  elsif p_action='start' then
    if me.id<>r.host_id or r.status<>'lobby' then raise exception 'host only'; end if;
    select count(*) into n from public.werewolf_players where room_id=r.id;
    if n<6 then raise exception 'at least 6 players are needed'; end if;
    if exists(select 1 from public.werewolf_players where room_id=r.id and not ready and id<>me.id) then raise exception 'everyone must be ready'; end if;
    -- Shuffle and deal roles on the database server only.
    with shuffled as (select id,row_number() over(order by gen_random_uuid()) rn from public.werewolf_players where room_id=r.id),
    assigned as (select id,case when rn<=greatest(1,n/4) then 'werewolf' when rn=greatest(1,n/4)+1 then 'seer' when rn=greatest(1,n/4)+2 then 'witch' else 'villager' end role from shuffled)
    insert into public.werewolf_roles(room_id,player_id,role) select r.id,id,role from assigned;
    update public.werewolf_rooms set status='playing',phase='wolves',day=1,public_state='{"events":[]}'::jsonb,updated_at=now() where id=r.id;
  elsif p_action='message' then
    if r.status<>'playing' or r.phase<>'discussion' or not me.alive then raise exception 'discussion is closed'; end if;
    if length(trim(coalesce(p_body,''))) not between 1 and 500 then raise exception 'message length invalid'; end if;
    insert into public.werewolf_messages(room_id,player_id,body) values(r.id,me.id,trim(p_body));
  elsif p_action='open_vote' then
    if me.id<>r.host_id or r.phase<>'discussion' then raise exception 'host only'; end if;
    update public.werewolf_rooms set phase='vote',updated_at=now() where id=r.id;
  elsif p_action='leave' then
    if r.status<>'lobby' or me.id=r.host_id then raise exception 'cannot leave this room'; end if;
    delete from public.werewolf_players where id=me.id;
  elsif p_action in ('kill','inspect','heal','poison','skip','vote','abstain') then
    if r.status<>'playing' or not me.alive or exists(select 1 from public.werewolf_actions where room_id=r.id and day=r.day and phase=r.phase and player_id=me.id) then raise exception 'action unavailable'; end if;
    if r.phase='wolves' then
      if role_name<>'werewolf' or p_action<>'kill' then raise exception 'not allowed'; end if;
    elsif r.phase='seer' then
      if role_name<>'seer' or p_action<>'inspect' then raise exception 'not allowed'; end if;
    elsif r.phase='witch' then
      if role_name<>'witch' or p_action not in ('heal','poison','skip') then raise exception 'not allowed'; end if;
      if p_action='heal' and (select witch_heal_used from public.werewolf_roles where room_id=r.id and player_id=me.id) then raise exception 'healing potion used'; end if;
      if p_action='heal' and (p_target_id is null or p_target_id is distinct from (select target_id from public.werewolf_actions where room_id=r.id and day=r.day and phase='wolves' group by target_id order by count(*) desc,target_id limit 1)) then raise exception 'healing can only save the attacked player'; end if;
      if p_action='poison' and (select witch_poison_used from public.werewolf_roles where room_id=r.id and player_id=me.id) then raise exception 'poison used'; end if;
    elsif r.phase='vote' then if p_action not in ('vote','abstain') then raise exception 'not allowed'; end if;
    else raise exception 'actions are closed'; end if;
    if p_target_id is not null then
      select * into target from public.werewolf_players where room_id=r.id and id=p_target_id and alive;
      if not found or (r.phase in ('wolves','seer') and target.id=me.id) or (r.phase='vote' and target.id=me.id) then raise exception 'invalid target'; end if;
    elsif p_action in ('kill','inspect','poison','vote') then raise exception 'choose a target'; end if;
    if r.phase='wolves' and exists(select 1 from public.werewolf_roles where room_id=r.id and player_id=p_target_id and role='werewolf') then raise exception 'wolves cannot target their own pack'; end if;
    insert into public.werewolf_actions(room_id,day,phase,player_id,action,target_id) values(r.id,r.day,r.phase,me.id,p_action,p_target_id);
    if r.phase='seer' then update public.werewolf_actions set result=jsonb_build_object('targetId',target.id,'isWerewolf',exists(select 1 from public.werewolf_roles where room_id=r.id and player_id=target.id and role='werewolf')) where room_id=r.id and day=r.day and phase=r.phase and player_id=me.id; end if;
    if r.phase='witch' and p_action in ('heal','poison') then update public.werewolf_roles set witch_heal_used=witch_heal_used or p_action='heal',witch_poison_used=witch_poison_used or p_action='poison' where room_id=r.id and player_id=me.id; end if;
    select count(*) into n from public.werewolf_players p join public.werewolf_roles rr on rr.room_id=p.room_id and rr.player_id=p.id where p.room_id=r.id and p.alive and ((r.phase='wolves' and rr.role='werewolf') or (r.phase='seer' and rr.role='seer') or (r.phase='witch' and rr.role='witch') or r.phase='vote');
    if (select count(*) from public.werewolf_actions where room_id=r.id and day=r.day and phase=r.phase) < n then null;
    elsif r.phase='wolves' then
      if exists(select 1 from public.werewolf_players p join public.werewolf_roles rr on rr.room_id=p.room_id and rr.player_id=p.id where p.room_id=r.id and p.alive and rr.role='seer') then update public.werewolf_rooms set phase='seer',updated_at=now() where id=r.id;
      elsif exists(select 1 from public.werewolf_players p join public.werewolf_roles rr on rr.room_id=p.room_id and rr.player_id=p.id where p.room_id=r.id and p.alive and rr.role='witch') then update public.werewolf_rooms set phase='witch',updated_at=now() where id=r.id;
      else perform public.werewolf_resolve_night(r.id,r.day); end if;
    elsif r.phase='seer' then
      if exists(select 1 from public.werewolf_players p join public.werewolf_roles rr on rr.room_id=p.room_id and rr.player_id=p.id where p.room_id=r.id and p.alive and rr.role='witch') then update public.werewolf_rooms set phase='witch',updated_at=now() where id=r.id;
      else perform public.werewolf_resolve_night(r.id,r.day); end if;
    elsif r.phase='witch' then perform public.werewolf_resolve_night(r.id,r.day);
    elsif r.phase='vote' then
      select target_id,count(*) into vote_target,vote_count from public.werewolf_actions where room_id=r.id and day=r.day and phase='vote' and action='vote' group by target_id order by count(*) desc,target_id limit 1;
      if vote_count is not null and vote_count>(select count(*)/2 from public.werewolf_players where room_id=r.id and alive) then killed:=array[vote_target]; update public.werewolf_players set alive=false where id=vote_target; end if;
      update public.werewolf_rooms set public_state=jsonb_set(public_state,'{events}',coalesce(public_state->'events','[]'::jsonb)||jsonb_build_array(jsonb_build_object('type','vote','day',r.day,'deaths',to_jsonb(killed))),true),updated_at=now() where id=r.id;
      select count(*) filter(where rr.role='werewolf'),count(*) filter(where rr.role<>'werewolf') into wolves,town from public.werewolf_players p join public.werewolf_roles rr on rr.room_id=p.room_id and rr.player_id=p.id where p.room_id=r.id and p.alive;
      winner_name:=case when wolves=0 then 'town' when wolves>=town then 'werewolves' else null end;
      if winner_name is not null then update public.werewolf_rooms set status='finished',phase='finished',winner=winner_name,updated_at=now() where id=r.id;
      else update public.werewolf_rooms set phase='wolves',day=r.day+1,updated_at=now() where id=r.id; end if;
    end if;
  else raise exception 'unknown action'; end if;
  return public.werewolf_get_state(r.id,p_token);
end $$;

revoke all on function public.werewolf_resolve_night(uuid,integer) from public,anon,authenticated;
revoke all on function public.werewolf_create_room(text,text),public.werewolf_join_room(text,text,text),public.werewolf_get_state(uuid,text),public.werewolf_act(uuid,text,text,uuid,text) from public;
grant execute on function public.werewolf_create_room(text,text),public.werewolf_join_room(text,text,text),public.werewolf_get_state(uuid,text),public.werewolf_act(uuid,text,text,uuid,text) to anon,authenticated;
