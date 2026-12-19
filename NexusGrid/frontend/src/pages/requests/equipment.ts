/** Equipment request statuses and the consolidated list for the management. */
import { equipmentApi } from '@/lib/api';
import { buildCsvSection, downloadCsv } from '@/lib/csv';
import { formatDate } from '@/lib/utils';
import type { EquipmentRequest, EquipmentStatus, PaginatedResponse } from '@/types';

export type EquipmentPage = PaginatedResponse<EquipmentRequest> & { counts: Record<EquipmentStatus, number> };

export const EQUIPMENT_STATUSES: { value: EquipmentStatus; label: string }[] = [
  { value: 'Pending', label: 'Pending' },
  { value: 'Submitted', label: 'Sent to management' },
  { value: 'Approved', label: 'Approved' },
  { value: 'Rejected', label: 'Rejected' },
  { value: 'Issued', label: 'Issued' },
];

export const statusLabel = (s: EquipmentStatus) => EQUIPMENT_STATUSES.find((x) => x.value === s)?.label ?? s;

/** Allowed next states (mirrors EQUIPMENT_TRANSITIONS on the server). */
const NEXT: Record<EquipmentStatus, EquipmentStatus[]> = {
  Pending: ['Submitted', 'Rejected'],
  Submitted: ['Approved', 'Rejected', 'Pending'],
  Approved: ['Issued', 'Submitted', 'Rejected'],
  Rejected: ['Pending'],
  Issued: ['Approved'],
};

/** States every one of these requests can move to. */
export function commonNext(rows: EquipmentRequest[]): EquipmentStatus[] {
  if (!rows.length) return [];
  return NEXT[rows[0].status].filter((s) => rows.every((r) => NEXT[r.status].includes(s)));
}

/** Every request matching the filters, not just the page on screen. */
export async function fetchAllEquipment(filters: Record<string, unknown>): Promise<EquipmentRequest[]> {
  const rows: EquipmentRequest[] = [];
  for (let page = 1; ; page += 1) {
    const data = (await equipmentApi.list({ ...filters, page, page_size: 100 })).data as EquipmentPage;
    rows.push(...data.results);
    if (page >= data.total_pages) return rows;
  }
}

const stamp = () => new Date().toISOString().slice(0, 10);
const rs = (n: number) => `Rs. ${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
// Rejected requests cost nothing (same rule as the budget report).
const counted = (rows: EquipmentRequest[]) => rows.filter((r) => r.status !== 'Rejected');
const totalCost = (rows: EquipmentRequest[]) => counted(rows).reduce((n, r) => n + r.line_total, 0);
const lines = (...parts: string[]) => parts.filter(Boolean).join('\n');

export async function exportEquipmentPdf(rows: EquipmentRequest[]) {
  const { generatePdfReport } = await import('@/lib/pdfReport');
  generatePdfReport({
    orientation: 'landscape',
    title: 'Equipment requests',
    subtitle: 'Consolidated list for management approval',
    meta: [
      `${rows.length} request${rows.length === 1 ? '' : 's'}, ${counted(rows).reduce((n, r) => n + r.quantity, 0)} items, ${rs(totalCost(rows))} in total (approximate until issued)`,
      ...(rows.length > counted(rows).length ? [`${rows.length - counted(rows).length} rejected request(s) are listed but not counted in the total.`] : []),
    ],
    tables: [{
      wrap: true,
      columns: [
        { header: '#', key: 'n', width: 26 },
        { header: 'Staff member', key: 'staff', width: 98 },
        { header: 'Item', key: 'item', width: 88 },
        { header: 'Qty', key: 'qty', width: 36, align: 'right' },
        { header: 'Cost', key: 'cost', width: 84, align: 'right' },
        { header: 'Configuration, brand', key: 'spec' },
        { header: 'Job', key: 'job' },
        { header: 'Reason', key: 'reason' },
        { header: 'Status', key: 'status', width: 92 },
      ],
      rows: rows.map((r, i) => ({
        n: i + 1,
        staff: lines(r.requested_by_username, r.requested_by_role, r.labs.join(', ')),
        item: lines(r.category, r.item_name),
        qty: r.quantity,
        cost: lines(rs(r.line_total), r.quantity > 1 ? `${rs(Number(r.cost))} each` : ''),
        spec: lines(r.configuration, r.brand && `Brand: ${r.brand}`, r.reference_url) || '-',
        job: lines(r.job_domain, r.job_details),
        reason: r.reason,
        status: lines(statusLabel(r.status), `Asked ${formatDate(r.requested_at)}`),
      })),
      footer: { item: 'Total (excl. rejected)', qty: counted(rows).reduce((n, r) => n + r.quantity, 0), cost: rs(totalCost(rows)) },
    }],
    fileName: `equipment-requests-${stamp()}.pdf`,
  });
}

export function exportEquipmentCsv(rows: EquipmentRequest[]) {
  downloadCsv([buildCsvSection(
    'Equipment requests',
    ['No.', 'Staff member', 'Role', 'Labs', 'Category', 'Item', 'Quantity', 'Cost each (Rs)', 'Total (Rs)', 'Configuration', 'Brand', 'URL', 'Job domain', 'Job details', 'Reason', 'Requested', 'Status', 'Note'],
    rows.map((r, i) => [i + 1, r.requested_by_username, r.requested_by_role, r.labs.join('; '), r.category, r.item_name, r.quantity, r.cost, r.line_total.toFixed(2),
      r.configuration, r.brand, r.reference_url, r.job_domain, r.job_details, r.reason, formatDate(r.requested_at), statusLabel(r.status), r.admin_note]),
  )], `equipment-requests-${stamp()}.csv`);
}
