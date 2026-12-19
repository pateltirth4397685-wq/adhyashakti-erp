-- =====================================================================
-- ADHYASHAKTI AIR TECHNOLOGY ERP — 05 DOCUMENT STORAGE (Supabase Storage)
-- Private bucket; files are read through short-lived signed URLs.
-- =====================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('documents', 'documents', false, 26214400,
        array['application/pdf','image/png','image/jpeg','image/webp','image/heic',
              'text/csv','application/vnd.ms-excel',
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              'application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "aat docs read" on storage.objects;
create policy "aat docs read" on storage.objects for select to authenticated
  using (bucket_id = 'documents' and public.is_member());

drop policy if exists "aat docs insert" on storage.objects;
create policy "aat docs insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'documents' and public.can_write());

drop policy if exists "aat docs delete" on storage.objects;
create policy "aat docs delete" on storage.objects for delete to authenticated
  using (bucket_id = 'documents' and public.can_write());
