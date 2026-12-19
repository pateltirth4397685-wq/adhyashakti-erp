import { useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { friendlyError, qAll, useQuery } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import { deleteDocument, uploadFiles } from '../lib/storage';
import { ErrorBox, Field, FilePicker, Loading, Modal, PageHeader, useConfirm, useToast } from '../components/ui';
import { PartySelect, useMasters } from '../components/Masters';
import DataTable from '../components/DataTable';
import { DocPreview, downloadDoc } from '../components/Attachments';

const CATS = [['purchase_bill', 'Purchase bills'], ['sales_invoice', 'Sales invoices'], ['expense_bill', 'Expense bills'], ['bank_statement', 'Bank statements'],
  ['payment_receipt', 'Payment receipts'], ['payment_proof', 'Payment proofs'], ['supplier_doc', 'Supplier documents'], ['customer_doc', 'Customer documents'],
  ['service_report', 'Service reports'], ['delivery_challan', 'Delivery challans'], ['quotation', 'Quotations'], ['other', 'Other']];
const CAT_LABEL = Object.fromEntries(CATS);

const linkFor = (d) => {
  if (!d.entity_id) return null;
  switch (d.entity_type) {
    case 'invoice': return null; // resolved below via doc type lookup
    case 'payment': return null;
    case 'expense': return `/expenses?open=${d.entity_id}`;
    case 'party': return `/parties/${d.entity_id}`;
    case 'service_report': return `/service/${d.entity_id}`;
    case 'item': return `/items/${d.entity_id}`;
    default: return null;
  }
};

export default function Documents() {
  const { canWrite, partyById } = useMasters();
  const toast = useToast();
  const confirm = useConfirm();
  const [cat, setCat] = useState('');
  const [preview, setPreview] = useState(null);
  const [upload, setUpload] = useState(false);
  const { data, loading, error, reload } = useQuery(async () => {
    const docs = await qAll(() => supabase.from('documents').select('*').order('uploaded_at', { ascending: false }));
    const invIds = docs.filter((d) => d.entity_type === 'invoice' && d.entity_id).map((d) => d.entity_id);
    const payIds = docs.filter((d) => d.entity_type === 'payment' && d.entity_id).map((d) => d.entity_id);
    const invs = invIds.length ? await qAll(() => supabase.from('invoices').select('id, doc_type, doc_no').in('id', invIds)) : [];
    const pays = payIds.length ? await qAll(() => supabase.from('payments').select('id, direction, voucher_no').in('id', payIds)) : [];
    return docs.map((d) => {
      const inv = invs.find((i) => i.id === d.entity_id);
      const pay = pays.find((p) => p.id === d.entity_id);
      return { ...d, link: inv ? `/docs/${inv.doc_type}/${inv.id}` : pay ? `/payments/${pay.direction}/${pay.id}` : linkFor(d), ref: inv?.doc_no || pay?.voucher_no || '' };
    });
  }, []);
  const rows = (data || []).filter((d) => !cat || d.category === cat);
  const del = async (d) => {
    if (!(await confirm({ message: `Delete ${d.file_name} permanently?`, danger: true, confirmText: 'Delete' }))) return;
    try { await deleteDocument(d); toast('Deleted'); reload(); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  return (
    <div>
      <PageHeader title="Document Storage" sub="All uploaded bills, statements, receipts and reports">
        <select value={cat} onChange={(e) => setCat(e.target.value)}><option value="">All categories</option>{CATS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        {canWrite && <button className="btn primary" onClick={() => setUpload(true)}>+ Upload</button>}
      </PageHeader>
      <ErrorBox error={error} onRetry={reload} />
      {loading ? <Loading /> : (
        <div className="card">
          <DataTable title="Documents" rows={rows}
            columns={[{ key: 'file_name', label: 'File', render: (d) => <button className="linklike" onClick={() => setPreview(d)}>{d.file_name}</button> },
              { key: 'category', label: 'Category', value: (d) => CAT_LABEL[d.category] || d.category },
              { key: 'party', label: 'Party', value: (d) => partyById[d.party_id]?.name },
              { key: 'ref', label: 'Linked to', render: (d) => (d.link ? <Link to={d.link}>{d.ref || d.entity_type}</Link> : d.entity_type || '—'), value: (d) => d.ref || d.entity_type },
              { key: 'size', label: 'Size', align: 'right', value: (d) => (d.size_bytes ? (d.size_bytes / 1024).toFixed(0) + ' KB' : '') },
              { key: 'uploaded_at', label: 'Uploaded', value: (d) => fmtDateTime(d.uploaded_at) },
              { key: 'x', label: '', export: false, render: (d) => (
                <span className="row-actions">
                  <button className="btn tiny" onClick={() => downloadDoc(d).catch((e) => toast(friendlyError(e), 'error'))}>Download</button>
                  {canWrite && <button className="btn tiny danger" onClick={() => del(d)}>Delete</button>}
                </span>) }]} />
        </div>
      )}
      {preview && <DocPreview doc={preview} onClose={() => setPreview(null)} />}
      {upload && <UploadModal onClose={(ok) => { setUpload(false); if (ok) reload(); }} />}
    </div>
  );
}

function UploadModal({ onClose }) {
  const toast = useToast();
  const [files, setFiles] = useState([]);
  const [f, setF] = useState({ category: 'other', party_id: null, notes: '' });
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!files.length) { toast('Choose files', 'error'); return; }
    setBusy(true);
    try {
      await uploadFiles(files, { category: f.category, partyId: f.party_id, entityType: f.party_id ? 'party' : null, entityId: f.party_id, notes: f.notes });
      toast('Uploaded'); onClose(true);
    } catch (e) { toast(friendlyError(e), 'error'); setBusy(false); }
  };
  return (
    <Modal title="Upload documents" onClose={() => onClose(false)} width={620}
      footer={<><button className="btn" onClick={() => onClose(false)}>Cancel</button><button className="btn primary" disabled={busy} onClick={go}>{busy ? 'Uploading…' : 'Upload'}</button></>}>
      <div className="form-grid">
        <Field label="Category"><select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{CATS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Party (optional)" span={2}><PartySelect value={f.party_id} onChange={(v) => setF({ ...f, party_id: v })} /></Field>
        <Field label="Notes" span={3}><input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
      <FilePicker files={files} onChange={setFiles} accept=".pdf,image/*,.xls,.xlsx,.csv,.doc,.docx" label="Choose files" />
      <p className="muted">Tip: files attached from an invoice, payment or expense screen are linked to that transaction automatically.</p>
    </Modal>
  );
}
