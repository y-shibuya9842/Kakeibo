-- Supabase SQL Editor で一度実行してください。
begin;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
create table private.kakeibo_owner (
  singleton boolean primary key default true check (singleton),
  user_id uuid not null unique references auth.users(id) on delete cascade
);
revoke all on private.kakeibo_owner from public, anon, authenticated;

-- SECURITY DEFINER exposes only a boolean, never the private owner table.
create function public.is_kakeibo_owner() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from private.kakeibo_owner where user_id = auth.uid());
$$;
revoke all on function public.is_kakeibo_owner() from public, anon;
grant execute on function public.is_kakeibo_owner() to authenticated;

create table public.expenses (
  user_id uuid not null references auth.users(id) on delete cascade,
  id text not null check (length(id) between 1 and 128),
  title text not null check (length(trim(title)) between 1 and 40),
  amount bigint not null check (amount between 1 and 2147483647),
  category text not null check (category in ('食費', '交通費', '日用品', '娯楽', '固定費', 'その他')),
  date date not null,
  memo text not null default '' check (length(memo) <= 100),
  created_at timestamptz not null,
  primary key (user_id, id)
);

create table public.expense_legacy_imports (
  user_id uuid not null references auth.users(id) on delete cascade,
  legacy_id text not null check (length(legacy_id) between 1 and 128),
  primary key (user_id, legacy_id)
);

alter table public.expenses enable row level security;
alter table public.expense_legacy_imports enable row level security;
revoke all on public.expenses, public.expense_legacy_imports from public, anon, authenticated;
grant select, insert, update, delete on public.expenses to authenticated;
grant select, insert on public.expense_legacy_imports to authenticated;

create policy expense_select on public.expenses for select to authenticated
  using ((select auth.uid()) = user_id and (select public.is_kakeibo_owner()));
create policy expense_insert on public.expenses for insert to authenticated
  with check ((select auth.uid()) = user_id and (select public.is_kakeibo_owner()));
create policy expense_update on public.expenses for update to authenticated
  using ((select auth.uid()) = user_id and (select public.is_kakeibo_owner()))
  with check ((select auth.uid()) = user_id and (select public.is_kakeibo_owner()));
create policy expense_delete on public.expenses for delete to authenticated
  using ((select auth.uid()) = user_id and (select public.is_kakeibo_owner()));
create policy legacy_select on public.expense_legacy_imports for select to authenticated
  using ((select auth.uid()) = user_id and (select public.is_kakeibo_owner()));
create policy legacy_insert on public.expense_legacy_imports for insert to authenticated
  with check ((select auth.uid()) = user_id and (select public.is_kakeibo_owner()));

-- Both operations are atomic: a validation failure rolls back all changes.
create function public.import_legacy_expenses(items jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_kakeibo_owner() then
    raise exception 'Unauthorized';
  end if;
  if jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) > 10000 then
    raise exception 'Invalid import';
  end if;
  with input as (
    select * from jsonb_to_recordset(items) as x(id text, title text, amount bigint, category text, date date, memo text, "createdAt" timestamptz)
  ), imported as (
    insert into public.expense_legacy_imports(user_id, legacy_id)
    select auth.uid(), id from input
    on conflict (user_id, legacy_id) do nothing
    returning legacy_id
  )
  insert into public.expenses(user_id, id, title, amount, category, date, memo, created_at)
  select auth.uid(), input.id, input.title, input.amount, input.category, input.date, coalesce(input.memo, ''), input."createdAt"
  from input join imported on imported.legacy_id = input.id
  on conflict (user_id, id) do nothing;
end;
$$;

create function public.replace_expenses(items jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_kakeibo_owner() then
    raise exception 'Unauthorized';
  end if;
  if jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) > 10000 then
    raise exception 'Invalid backup';
  end if;
  delete from public.expenses where user_id = auth.uid();
  insert into public.expenses(user_id, id, title, amount, category, date, memo, created_at)
  select auth.uid(), x.id, x.title, x.amount, x.category, x.date, coalesce(x.memo, ''), x."createdAt"
  from jsonb_to_recordset(items) as x(id text, title text, amount bigint, category text, date date, memo text, "createdAt" timestamptz);
end;
$$;

revoke all on function public.import_legacy_expenses(jsonb) from public, anon;
revoke all on function public.replace_expenses(jsonb) from public, anon;
grant execute on function public.import_legacy_expenses(jsonb) to authenticated;
grant execute on function public.replace_expenses(jsonb) to authenticated;
commit;
