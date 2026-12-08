-- Appli Trading : tables à elle (séparées de Budget, Camion et Cuisine).
create table if not exists public.trading_docs (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  coll text not null,
  id text not null,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  deleted boolean not null default false,
  primary key (user_id, coll, id)
);
alter table public.trading_docs enable row level security;
create policy "trading docs: lecture" on public.trading_docs for select using (auth.uid() = user_id);
create policy "trading docs: ajout" on public.trading_docs for insert with check (auth.uid() = user_id);
create policy "trading docs: modification" on public.trading_docs for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "trading docs: suppression" on public.trading_docs for delete using (auth.uid() = user_id);
grant select, insert, update, delete on public.trading_docs to authenticated;

-- Calendrier économique + news, rempli chaque matin par la tâche programmée de Claude (lecture seule pour l'appli)
create table if not exists public.trading_brief (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.trading_brief enable row level security;
create policy "trading brief: lecture" on public.trading_brief for select to authenticated using (true);
grant select on public.trading_brief to authenticated;

create table if not exists public.trading_push_subs (
  endpoint text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  sub jsonb not null,
  lead_min int not null default 15,
  morning_at text not null default '08:00',
  morning_on boolean not null default true,
  last_morning date,
  sent jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.trading_push_subs enable row level security;
create policy "trading abonnements: lecture" on public.trading_push_subs for select using (auth.uid() = user_id);
create policy "trading abonnements: ajout" on public.trading_push_subs for insert with check (auth.uid() = user_id);
create policy "trading abonnements: modification" on public.trading_push_subs for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "trading abonnements: suppression" on public.trading_push_subs for delete using (auth.uid() = user_id);
grant select, insert, update, delete on public.trading_push_subs to authenticated;

create table if not exists public.trading_push_config (id int primary key default 1, public_key text, private_key text, cron_token text);
alter table public.trading_push_config enable row level security;
revoke all on public.trading_push_config from anon, authenticated;

-- Réveil toutes les 5 minutes : alerte avant les grosses annonces et résumé du matin
select cron.unschedule(jobname) from cron.job where jobname = 'trading-alertes';
select cron.schedule('trading-alertes', '*/5 * * * *', $$
  select net.http_post(
    url := 'https://oazgpzpjdtpekgpyqtnr.supabase.co/functions/v1/Trading?action=cron',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-token',(select cron_token from public.trading_push_config where id = 1)),
    body := '{}'::jsonb
  );
$$);

-- Captures d'écran de fin de session (stockage privé : chacun ne voit que son dossier)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('trading-captures', 'trading-captures', false, 8388608, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;
create policy "trading captures: lecture" on storage.objects for select to authenticated
  using (bucket_id = 'trading-captures' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "trading captures: ajout" on storage.objects for insert to authenticated
  with check (bucket_id = 'trading-captures' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "trading captures: suppression" on storage.objects for delete to authenticated
  using (bucket_id = 'trading-captures' and (storage.foldername(name))[1] = auth.uid()::text);
