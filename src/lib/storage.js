import { supabase } from './supabase';
import { ApiError, newId, q } from './api';

const BUCKET = 'documents';
export const MAX_FILE_MB = 25;

export async function uploadFiles(files, { category = 'other', entityType = null, entityId = null, partyId = null, notes = null } = {}) {
  const saved = [];
  for (const file of Array.from(files || [])) {
    if (file.size > MAX_FILE_MB * 1024 * 1024) throw new Error(`${file.name} is larger than ${MAX_FILE_MB} MB`);
    const year = new Date().getFullYear();
    const clean = file.name.replace(/[^\w.\-]+/g, '_').slice(-80);
    const path = `${category}/${year}/${newId()}-${clean}`;
    const { error } = await supabase.storage.from(BUCKET).upload(path, file, { contentType: file.type || undefined, upsert: false });
    if (error) throw new ApiError(error);
    const row = await q(supabase.from('documents').insert({
      file_path: path, file_name: file.name, mime_type: file.type, size_bytes: file.size,
      category, entity_type: entityType, entity_id: entityId, party_id: partyId, notes,
    }).select().single());
    saved.push(row);
  }
  return saved;
}

export async function signedUrl(path, download = false) {
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(path, 600, download ? { download: true } : undefined);
  if (error) throw new ApiError(error);
  return data.signedUrl;
}

export async function deleteDocument(doc) {
  const { error } = await supabase.storage.from(BUCKET).remove([doc.file_path]);
  if (error) throw new ApiError(error);
  await q(supabase.from('documents').delete().eq('id', doc.id));
}

export async function linkDocuments(ids, { entityType, entityId, partyId }) {
  if (!ids.length) return;
  await q(supabase.from('documents').update({ entity_type: entityType, entity_id: entityId, party_id: partyId }).in('id', ids));
}
