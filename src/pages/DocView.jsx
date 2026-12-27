import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { friendlyError, q, rpc, useQuery } from '../lib/api';
import { amountInWords, DOC_TYPES, fmtDate, fmtDateTime, inr, num, qty, stateName } from '../lib/format';
import { invoicePdf } from '../lib/pdf';
import { INVOICE_STYLE_KEY, invoiceStyle } from '../lib/tallyPdf';
import { Badge, ErrorBox, Loading, PageHeader, useConfirm, useToast } from '../components/ui';
import { useMasters } from '../components/Masters';
import Attachments from '../components/Attachments';
import { PaymentForm } from './Payments';

export default function DocView() {
  const { type, id } = useParams();
  const meta = DOC_TYPES[type];
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const { partyById, itemById, canWrite, isAdmin } = useMasters();
  const [pay, setPay] = useState(false);
  const [pdfStyle, setPdfStyle] = useState(invoiceStyle());
  const changeStyle = (v) => { setPdfStyle(v); try { localStorage.setItem(INVOICE_STYLE_KEY, v); } catch { /* ignore */ } };
  const { data, loading, error, reload } = useQuery(async () => {
    const inv = await q(supabase.from('invoices').select('*').eq('id', id).single());
    const [lines, allocs, notes, against, created, challan] = await Promise.all([
      q(supabase.from('invoice_lines').select('*').eq('invoice_id', id).order('line_no')),
      q(supabase.from('allocations').select('*').eq('invoice_id', id).order('created_at')),
      q(supabase.from('allocations').select('*').eq('source_type', 'return').eq('source_id', id)),
      inv.against_invoice_id ? q(supabase.from('invoices').select('id, doc_no, doc_type').eq('id', inv.against_invoice_id).single()) : null,
      q(supabase.from('invoices').select('id, doc_no, doc_type, status').or(`quotation_id.eq.${id},challan_id.eq.${id},against_invoice_id.eq.${id}`)),
      inv.challan_id ? q(supabase.from('invoices').select('doc_no').eq('id', inv.challan_id).maybeSingle()) : null,
    ]);
    const payIds = allocs.filter((a) => a.source_type === 'payment').map((a) => a.source_id);
    const retIds = [...allocs.filter((a) => a.source_type === 'return').map((a) => a.source_id), ...notes.map((n) => n.invoice_id)];
    const [payments, rets] = await Promise.all([
      payIds.length ? q(supabase.from('payments').select('id, voucher_no, pay_date, mode, reference_no, direction').in('id', payIds)) : [],
      retIds.length ? q(supabase.from('invoices').select('id, doc_no, doc_date, doc_type').in('id', retIds)) : [],
    ]);
    return { inv, lines, allocs, notes, against, created, payments, rets, challanNo: challan?.doc_no || '' };
  }, [id]);

  // on-screen preview: the same Tally Prime layout that prints / downloads
  const [preview, setPreview] = useState({ url: '', err: '' });
  const [showPreview, setShowPreview] = useState(() => { try { return localStorage.getItem('aat_show_preview') !== '0'; } catch { return true; } });
  const tallyDoc = ['sale', 'purchase', 'sale_return', 'purchase_return'].includes(type);
  useEffect(() => {
    if (!data || !tallyDoc || !showPreview) return undefined;
    let url = ''; let gone = false;
    const party = partyById[data.inv.party_id];
    invoicePdf({ inv: { ...data.inv, against_no: data.against?.doc_no }, lines: data.lines, party, mode: 'blob', itemById, challanNo: data.challanNo })
      .then((blob) => { if (gone || !blob) return; url = URL.createObjectURL(blob); setPreview({ url, err: '' }); })
      .catch((e) => { if (!gone) setPreview({ url: '', err: e.message }); });
    return () => { gone = true; if (url) URL.revokeObjectURL(url); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, pdfStyle, showPreview, tallyDoc, partyById]);
  const togglePreview = () => { const v = !showPreview; setShowPreview(v); try { localStorage.setItem('aat_show_preview', v ? '1' : '0'); } catch { /* ignore */ } };

  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  const { inv, lines, allocs, notes, against, created, payments, rets, challanNo } = data;
  const party = partyById[inv.party_id];
  const balance = num(inv.grand_total) - num(inv.paid_amount);
  const cancelled = inv.status === 'cancelled';
  const pdf = (mode) => invoicePdf({ inv: { ...inv, against_no: against?.doc_no }, lines, party, mode, itemById, challanNo })
    .catch((e) => toast('PDF error: ' + e.message, 'error'));

  const cancel = async () => {
    const reason = await confirm({ title: `Cancel ${inv.doc_no}?`, danger: true, confirmText: 'Cancel document', prompt: 'Reason for cancellation',
      message: meta.accounting
        ? 'A reversal entry will be posted on the same date: ledger, GST and stock effects are reversed. Payments linked to this document become on-account advances. The document number stays reserved.'
        : 'This document will be marked cancelled.' });
    if (!reason) return;
    try { await rpc('cancel_invoice', { p_id: id, p_reason: reason }); toast('Document cancelled'); reload(); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  const del = async () => {
    if (!(await confirm({ message: `Delete ${inv.doc_no} permanently?`, danger: true, confirmText: 'Delete' }))) return;
    try { await rpc('delete_document', { p_id: id }); toast('Deleted'); nav(`/docs/${type}`); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  const delSaleNow = async () => {
    if (!(await confirm({ title: `Delete ${inv.doc_no} permanently?`, danger: true, confirmText: 'Delete invoice',
      message: 'This sale invoice and all its ledger / GST / stock entries will be removed for ever. Payments linked to it stay saved as advance (on-account) for the party. This cannot be undone.' }))) return;
    try {
      await rpc('cancel_invoice', { p_id: id, p_reason: 'Deleted by user' });
      await rpc('delete_cancelled_invoice', { p_id: id });
      toast(`${inv.doc_no} deleted`); nav(`/docs/${type}`);
    } catch (e) { toast(friendlyError(e), 'error'); }
  };
  const delPermanent = async () => {
    if (!(await confirm({ title: `Delete ${inv.doc_no} permanently?`, danger: true, confirmText: 'Delete permanently',
      message: 'This cancelled document and all its ledger / GST / stock entries will be removed for ever. This cannot be undone.' }))) return;
    try { await rpc('delete_cancelled_invoice', { p_id: id }); toast(`${inv.doc_no} deleted`); nav(`/docs/${type}`); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  const setStatus = async (s) => {
    try { await rpc('set_document_status', { p_id: id, p_status: s }); toast('Status updated'); reload(); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  const removeAlloc = async (a) => {
    if (!(await confirm({ message: 'Remove this adjustment? The payment amount becomes an unadjusted advance.', confirmText: 'Remove' }))) return;
    try { await rpc('remove_allocation', { p_allocation: a.id }); toast('Adjustment removed'); reload(); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  const payDir = ['sale', 'purchase_return'].includes(type) ? 'in' : 'out';

  return (
    <div>
      <PageHeader title={`${meta.label} ${inv.doc_no}`} sub={<><Badge status={inv.status} /> {party?.name} • {fmtDate(inv.doc_date)}</>}>
        <button className="btn" onClick={() => pdf('save')}>⬇ PDF</button>
        {['sale', 'purchase', 'sale_return', 'purchase_return'].includes(type) && (
          <select value={pdfStyle} onChange={(e) => changeStyle(e.target.value)} title="Invoice print layout">
            <option value="tally">Layout: Tally Prime</option>
            <option value="classic">Layout: Adhyashakti (old)</option>
          </select>
        )}
        <button className="btn" onClick={() => pdf('print')}>🖨 Print</button>
        {canWrite && !cancelled && inv.status !== 'converted' && <Link className="btn" to={`/docs/${type}/${id}/edit`}>Edit</Link>}
        {canWrite && meta.accounting && !cancelled && balance > 0 && <button className="btn primary" onClick={() => setPay(true)}>{payDir === 'in' ? 'Receive Payment' : 'Make Payment'}</button>}
        {canWrite && type === 'sale' && !cancelled && <Link className="btn" to={`/docs/sale_return/new?against=${id}`}>Sales Return</Link>}
        {canWrite && type === 'purchase' && !cancelled && <Link className="btn" to={`/docs/purchase_return/new?against=${id}`}>Purchase Return</Link>}
        {canWrite && type === 'quotation' && !['cancelled', 'converted'].includes(inv.status) && <>
          <Link className="btn primary" to={`/docs/sale/new?from=${id}`}>Convert to Invoice</Link>
          <button className="btn" onClick={() => setStatus('accepted')}>Mark Accepted</button>
          <button className="btn" onClick={() => setStatus('rejected')}>Mark Rejected</button>
        </>}
        {canWrite && type === 'delivery_challan' && !['cancelled', 'converted'].includes(inv.status) && <>
          <Link className="btn primary" to={`/docs/sale/new?challan=${id}`}>Convert to Invoice</Link>
          {inv.status !== 'delivered' && <button className="btn" onClick={() => setStatus('delivered')}>Mark Delivered</button>}
        </>}
        {canWrite && !cancelled && <button className="btn danger" onClick={cancel}>Cancel</button>}
        {isAdmin && type === 'sale' && !cancelled && <button className="btn danger" onClick={delSaleNow}>Delete invoice</button>}
        {canWrite && !meta.accounting && <button className="btn danger" onClick={del}>Delete</button>}
        {isAdmin && meta.accounting && cancelled && <button className="btn danger" onClick={delPermanent}>🗑 Delete permanently</button>}
      </PageHeader>
      {tallyDoc && (
        <div className="card">
          <div className="card-head">
            <h3>Invoice preview {pdfStyle === 'tally' ? '(Tally Prime layout)' : '(Adhyashakti layout)'}</h3>
            <button className="btn small" onClick={togglePreview}>{showPreview ? 'Hide preview' : 'Show preview'}</button>
          </div>
          {showPreview && (preview.err ? <div className="error-box">Preview error: {preview.err}</div>
            : preview.url ? <iframe title="Invoice preview" src={preview.url + '#toolbar=1&navpanes=0&view=FitH'} style={{ width: '100%', height: '1150px', border: '1px solid #d0d7e2', borderRadius: 6, background: '#fff' }} />
              : <Loading />)}
        </div>
      )}
      {cancelled && <div className="error-box">Cancelled on {fmtDateTime(inv.cancelled_at)} — {inv.cancel_reason}</div>}
      <div className="grid-3">
        <div className="card">
          <h4 className="muted">{meta.partyType === 'supplier' ? 'Supplier' : 'Customer'}</h4>
          <Link to={`/parties/${inv.party_id}`}><b>{party?.name}</b></Link>
          <div>{party?.address}</div>
          <div>{party?.gstin && 'GSTIN ' + party.gstin}</div>
          <div>{party?.phone}</div>
        </div>
        <div className="card kv">
          <div><span>Date</span>{fmtDate(inv.doc_date)}</div>
          {inv.due_date && <div><span>{type === 'quotation' ? 'Valid till' : 'Due date'}</span>{fmtDate(inv.due_date)}</div>}
          {inv.ref_no && <div><span>{type === 'purchase' ? 'Supplier bill' : 'Reference'}</span>{inv.ref_no} {inv.ref_date && `(${fmtDate(inv.ref_date)})`}</div>}
          <div><span>Place of supply</span>{stateName(inv.place_of_supply)} ({inv.is_igst ? 'IGST' : 'CGST+SGST'})</div>
          {against && <div><span>Against</span><Link to={`/docs/${against.doc_type}/${against.id}`}>{against.doc_no}</Link></div>}
          {type.startsWith('purchase') && <div><span>ITC</span>{inv.itc_eligible ? 'Eligible' : 'Not claimed'}</div>}
          {(inv.vehicle_no || inv.transporter) && <div><span>Transport</span>{[inv.transport_mode, inv.transporter, inv.vehicle_no, inv.lr_no].filter(Boolean).join(' / ')}</div>}
        </div>
        <div className="card kv">
          <div><span>Grand total</span><b>₹ {inr(inv.grand_total)}</b></div>
          {meta.accounting && <div><span>{type.endsWith('return') ? 'Adjusted / refunded' : 'Paid'}</span>₹ {inr(inv.paid_amount)}</div>}
          {meta.accounting && <div><span>Balance</span><b className={balance > 0 ? 'neg' : 'pos'}>₹ {inr(balance)}</b></div>}
          {created.map((c) => <div key={c.id}><span>Linked</span><Link to={`/docs/${c.doc_type}/${c.id}`}>{DOC_TYPES[c.doc_type].label} {c.doc_no}</Link> <Badge status={c.status} /></div>)}
        </div>
      </div>
      <div className="card">
        <div className="dt-wrap">
          <table className="table">
            <thead><tr><th>#</th><th>Description</th><th>HSN</th><th className="r">Qty</th><th className="r">Rate</th><th className="r">Disc%</th><th className="r">Taxable</th><th className="r">GST%</th>
              {inv.is_igst ? <th className="r">IGST</th> : <><th className="r">CGST</th><th className="r">SGST</th></>}<th className="r">Total</th></tr></thead>
            <tbody>{lines.map((l) => (
              <tr key={l.id}><td>{l.line_no}</td><td>{l.item_id ? <Link to={`/items/${l.item_id}`}>{l.description}</Link> : l.description}</td><td>{l.hsn}</td>
                <td className="r">{qty(l.qty)} {l.unit}</td><td className="r">{inr(l.rate)}</td><td className="r">{num(l.discount_pct) || ''}</td>
                <td className="r">{inr(l.taxable_value)}</td><td className="r">{num(l.gst_rate)}</td>
                {inv.is_igst ? <td className="r">{inr(l.igst)}</td> : <><td className="r">{inr(l.cgst)}</td><td className="r">{inr(l.sgst)}</td></>}
                <td className="r">{inr(l.total)}</td></tr>))}
            </tbody>
          </table>
        </div>
        <div className="totals-wrap">
          <div className="muted">{amountInWords(inv.grand_total)}{inv.notes && <p>Notes: {inv.notes}</p>}</div>
          <table className="totals"><tbody>
            <tr><td>Taxable value</td><td>{inr(inv.taxable_total)}</td></tr>
            {inv.is_igst ? <tr><td>IGST</td><td>{inr(inv.igst_total)}</td></tr> : <><tr><td>CGST</td><td>{inr(inv.cgst_total)}</td></tr><tr><td>SGST</td><td>{inr(inv.sgst_total)}</td></tr></>}
            {num(inv.other_charges) !== 0 && <tr><td>Other charges</td><td>{inr(inv.other_charges)}</td></tr>}
            {num(inv.round_off) !== 0 && <tr><td>Round off</td><td>{inr(inv.round_off)}</td></tr>}
            <tr className="grand"><td>Grand Total</td><td>₹ {inr(inv.grand_total)}</td></tr>
          </tbody></table>
        </div>
      </div>
      {meta.accounting && (allocs.length > 0 || notes.length > 0) && (
        <div className="card">
          <div className="card-head"><h3>Settlement history</h3></div>
          <table className="table"><thead><tr><th>Date</th><th>Document</th><th>Mode / Ref</th><th className="r">Amount</th><th /></tr></thead>
            <tbody>
              {allocs.map((a) => {
                const p = payments.find((x) => x.id === a.source_id);
                const r = rets.find((x) => x.id === a.source_id);
                return (
                  <tr key={a.id}><td>{fmtDate(a.alloc_date)}</td>
                    <td>{p ? <Link to={`/payments/${p.direction}/${p.id}`}>{p.voucher_no}</Link> : r ? <Link to={`/docs/${r.doc_type}/${r.id}`}>{r.doc_no}</Link> : '-'}</td>
                    <td>{p ? `${p.mode?.toUpperCase()} ${p.reference_no || ''}` : 'Credit/Debit note'}</td><td className="r">{inr(a.amount)}</td>
                    <td>{canWrite && a.source_type === 'payment' && !cancelled && <button className="btn tiny" onClick={() => removeAlloc(a)}>Remove</button>}</td></tr>
                );
              })}
              {notes.map((a) => {
                const r = rets.find((x) => x.id === a.invoice_id);
                return <tr key={a.id}><td>{fmtDate(a.alloc_date)}</td><td>Adjusted against {r ? <Link to={`/docs/${r.doc_type}/${r.id}`}>{r.doc_no}</Link> : '-'}</td><td>Note adjustment</td><td className="r">{inr(a.amount)}</td><td /></tr>;
              })}
            </tbody>
          </table>
        </div>
      )}
      <Attachments entityType="invoice" entityId={id} category={meta.docCategory} partyId={inv.party_id} />
      {pay && (
        <PaymentForm direction={payDir} initial={{ party_id: inv.party_id, amount: balance, allocations: { [id]: balance } }}
          onClose={() => setPay(false)} onSaved={() => { setPay(false); reload(); }} />
      )}
    </div>
  );
}
