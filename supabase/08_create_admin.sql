-- =====================================================================
-- ADHYASHAKTI AIR TECHNOLOGY ERP — 08 CREATE ADMIN LOGIN
-- Creates (or repairs) the owner's Admin login:
--     Email: adhyashaktiair17@gmail.com
-- The password is stored only as a bcrypt hash (never as plain text).
-- Safe to re-run: if the user already exists it is confirmed and made Admin;
-- the existing password is left unchanged.
-- Change the password after first login (Login screen > Forgot password).
-- =====================================================================
do $$
declare
  v_email text := 'adhyashaktiair17@gmail.com';
  v_hash  text := '$2a$10$zI9MjdVviYnz4HFZVys11uwCr2KnSBDWOpkwJ0TpKz8Wt.zHfyTj2';
  v_id    uuid;
  c text;
begin
  select id into v_id from auth.users where lower(email) = v_email;

  if v_id is null then
    v_id := gen_random_uuid();
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                            raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    values ('00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_email, v_hash, now(),
            '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Admin"}'::jsonb, now(), now());

    insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
    values (v_id::text, v_id, jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true),
            'email', now(), now(), now());
  else
    update auth.users set email_confirmed_at = coalesce(email_confirmed_at, now()) where id = v_id;
  end if;

  -- Supabase Auth cannot log in if these text columns are NULL; set '' where they exist
  foreach c in array array['confirmation_token','recovery_token','email_change_token_new','email_change',
                           'email_change_token_current','phone_change','phone_change_token','reauthentication_token']
  loop
    if exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = c) then
      execute format('update auth.users set %I = coalesce(%I, '''') where id = $1', c, c) using v_id;
    end if;
  end loop;

  -- make sure the profile exists and is an active Admin
  insert into public.profiles (id, email, full_name, role, active)
  values (v_id, v_email, 'Admin', 'admin', true)
  on conflict (id) do update set role = 'admin', active = true, email = excluded.email;
end $$;
