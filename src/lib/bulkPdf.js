// Download many invoices / payment vouchers at once: ALL of them in ONE PDF file.
import { PDFDocument } from 'pdf-lib';
import { supabase } from './supabase';
import { q } from './api';
import { invoicePdf, paymentPdf } from './pdf';

const safe = (s) => String(s || 'file').replace(/[\\/:*?"<>|]+/g, '-').trim();
const chunks = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };

// files: { name: Uint8Array(pdf) } in order -> one combined PDF download
async function saveOnePdf(files, name) {
  const merged = await PDFDocument.create();
  for (const bytes of Object.values(files)) {
    const src = await PDFDocument.load(bytes);
    const pages = await merged.copyPages(src, src.getPageIndices());
    pages.forEach((pg) => merged.addPage(pg));
  }
  merged.setTitle(name);
  const out = await merged.save();
  const url = URL.createObjectURL(new Blob([out], { type: 'application/pdf' }));
  const a = document.createElement('a');
  a.href = url; a.download = safe(name) + '.pdf';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
const unique = (files, name) => { let n = name; let i = 2; while (files[n + '.pdf']) n = `${name} (${i++})`; return n + '.pdf'; };

// ids: invoice ids (sale / purchase / returns). onProgress(done, total)
export async function downloadInvoicesZip({ ids, title, partyById = {}, itemById = {}, onProgress }) {
  if (!ids.length) throw new Error('No bills to download');
  const invs = []; const lines = [];
  for (const part of chunks(ids, 100)) {
    invs.push(...await q(supabase.from('invoices').select('*').in('id', part)));
    lines.push(...await q(supabase.from('invoice_lines').select('*').in('invoice_id', part).order('line_no').limit(10000)));
  }
  const challanIds = [...new Set(invs.map((i) => i.challan_id).filter(Boolean))];
  const againstIds = [...new Set(invs.map((i) => i.against_invoice_id).filter(Boolean))];
  const refs = challanIds.length || againstIds.length
    ? await q(supabase.from('invoices').select('id, doc_no').in('id', [...challanIds, ...againstIds])) : [];
  const refNo = Object.fromEntries(refs.map((r) => [r.id, r.doc_no]));
  const byInv = {};
  lines.forEach((l) => { (byInv[l.invoice_id] = byInv[l.invoice_id] || []).push(l); });
  invs.sort((a, b) => (a.doc_date < b.doc_date ? -1 : a.doc_date > b.doc_date ? 1 : String(a.doc_no).localeCompare(String(b.doc_no), 'en', { numeric: true })));
  const files = {};
  let done = 0;
  for (const inv of invs) {
    const blob = await invoicePdf({ inv: { ...inv, against_no: refNo[inv.against_invoice_id] }, lines: byInv[inv.id] || [], party: partyById[inv.party_id],
      mode: 'blob', itemById, challanNo: refNo[inv.challan_id] || '' });
    const party = partyById[inv.party_id]?.name || '';
    files[unique(files, safe(`${inv.doc_date} ${inv.doc_no} ${party}`).slice(0, 120))] = new Uint8Array(await blob.arrayBuffer());
    done += 1; if (onProgress) onProgress(done, invs.length);
  }
  await saveOnePdf(files, title);
  return invs.length;
}

export async function downloadPaymentsZip({ ids, title, partyById = {}, accountById = {}, onProgress }) {
  if (!ids.length) throw new Error('No vouchers to download');
  const pays = []; const allocs = [];
  for (const part of chunks(ids, 100)) {
    pays.push(...await q(supabase.from('payments').select('*').in('id', part)));
    allocs.push(...await q(supabase.from('allocations').select('*, invoice:invoices(id, doc_no, doc_type, doc_date, grand_total)')
      .eq('source_type', 'payment').in('source_id', part)));
  }
  const byPay = {};
  allocs.forEach((a) => { (byPay[a.source_id] = byPay[a.source_id] || []).push(a); });
  pays.sort((a, b) => (a.pay_date < b.pay_date ? -1 : a.pay_date > b.pay_date ? 1 : String(a.voucher_no).localeCompare(String(b.voucher_no), 'en', { numeric: true })));
  const files = {};
  let done = 0;
  for (const pay of pays) {
    const blob = paymentPdf({ pay, party: partyById[pay.party_id], account: accountById[pay.account_id], allocations: byPay[pay.id] || [], mode: 'blob' });
    const party = partyById[pay.party_id]?.name || '';
    files[unique(files, safe(`${pay.pay_date} ${pay.voucher_no} ${party}`).slice(0, 120))] = new Uint8Array(await blob.arrayBuffer());
    done += 1; if (onProgress) onProgress(done, pays.length);
  }
  await saveOnePdf(files, title);
  return pays.length;
}
