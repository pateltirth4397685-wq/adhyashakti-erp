import { useState } from 'react';
import { supabase } from '../lib/supabase';
import { friendlyError, q, useQuery } from '../lib/api';
import { deleteDocument, signedUrl, uploadFiles } from '../lib/storage';
import { fmtDateTime } from '../lib/format';
import { Modal, useConfirm, useToast } from './ui';
import { useMasters } from './Masters';

export function DocPreview({ doc, onClose }) {
  const { data: url, error } = useQuery(() => signedUrl(doc.file_path), [doc.id]);
  const isImg = /^image\//.test(doc.mime_type || '') || /\.(png|jpe?g|webp|gif)$/i.test(doc.file_name);
  const isPdf = /pdf/.test(doc.mime_type || '') || /\.pdf$/i.test(doc.file_name);
  return (
    <Modal title={doc.file_name} onClose={onClose} width={1000}>
      {error && <div className="error-box">{error}</div>}
      {url && isImg && <img src={url} alt={doc.file_name} style={{ maxWidth: '100%' }} />}
      {url && isPdf && <iframe title="preview" src={url} style={{ width: '100%', height: '75vh', border: 0 }} />}
      {url && !isImg && !isPdf && <p>Preview not available for this file type.</p>}
      {url && <div className="modal-actions"><a className="btn primary" href={url} target="_blank" rel="noreferrer">Open in new tab</a></div>}
    </Modal>
  );
}

export async function downloadDoc(doc) {
  const url = await signedUrl(doc.file_path, true);
  const a = document.createElement('a');
  a.href = url; a.download = doc.file_name; a.click();
}

export default function Attachments({ entityType, entityId, category = 'other', partyId = null, title = 'Attachments' }) {
  const { canWrite } = useMasters();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(null);
  const { data, reload } = useQuery(
    () => q(supabase.from('documents').select('*').eq('entity_type', entityType).eq('entity_id', entityId).order('uploaded_at', { ascending: false })),
    [entityType, entityId],
  );
  const upload = async (files) => {
    setBusy(true);
    try {
      await uploadFiles(files, { category, entityType, entityId, partyId });
      toast(`${files.length} file(s) uploaded`);
      reload();
    } catch (e) { toast(friendlyError(e), 'error'); }
    setBusy(false);
  };
  const remove = async (d) => {
    if (!(await confirm({ message: `Delete ${d.file_name}? The file will be permanently removed.`, danger: true, confirmText: 'Delete' }))) return;
    try { await deleteDocument(d); toast('File deleted'); reload(); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  return (
    <div className="card">
      <div className="card-head">
        <h3>{title}</h3>
        {canWrite && (
          <label className={`btn small ${busy ? 'disabled' : ''}`}>
            {busy ? 'Uploading…' : '📎 Upload'}
            <input type="file" multiple hidden disabled={busy} onChange={(e) => { if (e.target.files.length) upload([...e.target.files]); e.target.value = ''; }} />
          </label>
        )}
      </div>
      {(data || []).length === 0 && <div className="muted small-pad">No files attached.</div>}
      <ul className="filelist">
        {(data || []).map((d) => (
          <li key={d.id}>
            <button className="linklike" onClick={() => setPreview(d)}>{/pdf/i.test(d.mime_type) ? '📄' : '🖼'} {d.file_name}</button>
            <span className="muted">{fmtDateTime(d.uploaded_at)}</span>
            <span className="row-actions">
              <button className="btn tiny" onClick={() => downloadDoc(d).catch((e) => toast(friendlyError(e), 'error'))}>Download</button>
              {canWrite && <button className="btn tiny danger" onClick={() => remove(d)}>Delete</button>}
            </span>
          </li>
        ))}
      </ul>
      {preview && <DocPreview doc={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}
