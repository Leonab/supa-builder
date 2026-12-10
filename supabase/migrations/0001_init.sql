-- suparex initial schema: profiles, workspaces, invites, sessions, layouts.
-- Terminal output and live input ownership stay in the backend runtime;
-- Postgres holds metadata and layouts only.

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null,
  avatar_url text,
  avatar_color text not null default '#2dd4bf',
  created_at timestamptz not null default now()
);

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create type public.workspace_role as enum ('owner', 'member');

create table public.workspace_members (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.workspace_role not null default 'member',
  joined_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

create table public.workspace_invites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  invited_email text not null,
  invited_by uuid not null references auth.users (id),
  token_hash text not null,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create type public.session_visibility as enum ('private', 'workspace');
create type public.session_status as enum ('running', 'ended', 'expired');

create table public.terminal_sessions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  owner_id uuid not null references auth.users (id),
  title text not null default '',
  visibility public.session_visibility not null default 'private',
  status public.session_status not null default 'running',
  created_at timestamptz not null default now(),
  ended_at timestamptz
);

create table public.workspace_layouts (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  layout jsonb not null default '{"version": 1, "root": null}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

-- Membership helpers. security definer avoids recursive RLS on
-- workspace_members; both are read-only checks scoped to the caller.
create or replace function public.is_workspace_member (ws_id uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from workspace_members
    where workspace_id = ws_id and user_id = auth.uid()
  )
$$;

create or replace function public.is_workspace_owner (ws_id uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from workspace_members
    where workspace_id = ws_id and user_id = auth.uid() and role = 'owner'
  )
$$;

-- Create a profile whenever a user signs up.
create or replace function public.handle_new_user ()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  insert into public.profiles (id, display_name, avatar_color)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'display_name', split_part(new.email, '@', 1)),
    ('["#2dd4bf","#a78bfa","#fb923c","#f472b6","#60a5fa","#a3e635"]'::jsonb
      ->> floor(random() * 6)::int)
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Row-level security --------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.workspace_invites enable row level security;
alter table public.terminal_sessions enable row level security;
alter table public.workspace_layouts enable row level security;

-- profiles: own row always; teammates' rows when sharing a workspace.
create policy "profiles: read own"
  on public.profiles for select using (id = auth.uid());
create policy "profiles: read teammates"
  on public.profiles for select using (
    exists (
      select 1 from workspace_members mine
      join workspace_members theirs
        on theirs.workspace_id = mine.workspace_id
      where mine.user_id = auth.uid() and theirs.user_id = profiles.id
    )
  );
create policy "profiles: update own"
  on public.profiles for update using (id = auth.uid());

-- workspaces: members only.
create policy "workspaces: member read"
  on public.workspaces for select using (public.is_workspace_member (id));
create policy "workspaces: owner update"
  on public.workspaces for update using (public.is_workspace_owner (id));

-- workspace_members: visible to members of the same workspace.
create policy "members: member read"
  on public.workspace_members for select using (public.is_workspace_member (workspace_id));

-- invites: owners manage; redemption happens server-side in a transaction.
create policy "invites: owner read"
  on public.workspace_invites for select using (public.is_workspace_owner (workspace_id));
create policy "invites: owner write"
  on public.workspace_invites for insert with check (public.is_workspace_owner (workspace_id));
create policy "invites: owner update"
  on public.workspace_invites for update using (public.is_workspace_owner (workspace_id));

-- terminal_sessions: owner sees all their own; workspace members see only
-- sessions explicitly shared with the workspace.
create policy "sessions: owner read"
  on public.terminal_sessions for select using (owner_id = auth.uid());
create policy "sessions: shared read"
  on public.terminal_sessions for select using (
    visibility = 'workspace' and public.is_workspace_member (workspace_id)
  );
create policy "sessions: owner insert"
  on public.terminal_sessions for insert with check (
    owner_id = auth.uid() and public.is_workspace_member (workspace_id)
  );
create policy "sessions: owner update"
  on public.terminal_sessions for update using (owner_id = auth.uid());

-- workspace_layouts: strictly per-owner.
create policy "layouts: owner read"
  on public.workspace_layouts for select using (user_id = auth.uid());
create policy "layouts: owner insert"
  on public.workspace_layouts for insert with check (
    user_id = auth.uid() and public.is_workspace_member (workspace_id)
  );
create policy "layouts: owner update"
  on public.workspace_layouts for update using (user_id = auth.uid());

-- Realtime: presence + broadcast run on a private channel per workspace
-- (topic "workspace:<workspace_id>"). Private-channel authorization checks
-- membership through policies on realtime.messages.
create or replace function public.realtime_workspace_access (topic text)
returns boolean
language plpgsql stable security definer set search_path = public
as $$
declare
  ws uuid;
begin
  ws := substring(topic from '^workspace:([0-9a-f-]+)$')::uuid;
  if ws is null then
    return false;
  end if;
  return public.is_workspace_member (ws);
end;
$$;

create policy "realtime: workspace members read"
  on realtime.messages for select to authenticated
  using (
    realtime.messages.extension in ('broadcast', 'presence')
    and public.realtime_workspace_access (realtime.topic ())
  );

create policy "realtime: workspace members write"
  on realtime.messages for insert to authenticated
  with check (
    realtime.messages.extension in ('broadcast', 'presence')
    and public.realtime_workspace_access (realtime.topic ())
  );
