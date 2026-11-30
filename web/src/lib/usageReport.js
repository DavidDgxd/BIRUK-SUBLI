import { manilaToday } from './cashReward.js';
import { csvText } from './csv.js';
import { supabase } from './supabase.js';

/** code: 'validation' | 'forbidden' | 'db' */
export class UsageReportError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'UsageReportError';
    this.code = code;
  }
}

const ERROR_CODES = { '22023': 'validation', '42501': 'forbidden' };

function reportError(error) {
  return new UsageReportError(
    ERROR_CODES[error?.code] ?? 'db',
    String(error?.message ?? ''),
  );
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Current item count for every office (US-29).
 *
 * `get_usage_report` is a central-admin-only RPC. Its date window only affects
 * the logged/released columns; `items_currently_held` is always the current
 * custody snapshot, so a single-day window is enough for the admin overview.
 *
 * Resolves to a Map of office id → held item count.
 */
export async function listOfficeHeldCounts({ signal } = {}) {
  // The campus day, like defaultUsageRange(). The held count ignores the
  // window, but a UTC date would be yesterday in Manila before 08:00.
  const today = manilaToday();
  let query = supabase.rpc('get_usage_report', {
    p_start_date: today,
    p_end_date: today,
    p_office_id: null,
  });
  if (signal) query = query.abortSignal(signal);

  const { data, error } = await query;
  if (error) throw reportError(error);

  return new Map(
    (data ?? []).map((row) => [
      row.office_id,
      Number(row.items_currently_held) || 0,
    ]),
  );
}

/*
 * Usage report (US-30).
 *
 * The RPC returns counts only, so nothing here can leak a claimant, finder,
 * ID or cash detail. The screen table, the CSV and the PDF are all built from
 * usageReportTable(), so the three can never show different counts.
 *
 * "Held now" is the live custody count when the report runs, not the count on
 * the end date: transfers keep no history, so a past holder cannot be known.
 */

/** This campus month so far: the first of the month to today, Asia/Manila. */
export function defaultUsageRange(now = new Date()) {
  const to = manilaToday(now);
  return { from: `${to.slice(0, 8)}01`, to };
}

function count(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : 0;
}

/** Maps an RPC row onto the counts the report renders. */
export function mapUsageRow(row) {
  return {
    officeId: row.office_id,
    officeName: row.office_name || row.office_id,
    logged: count(row.items_logged),
    released: count(row.items_released),
    paidToFinder: count(row.items_paid_to_finder),
    held: count(row.items_currently_held),
  };
}

/** Per-office counts for an inclusive Asia/Manila date range. */
export async function fetchUsageReport(
  { from, to, officeId = null } = {},
  { signal } = {},
) {
  if (!DAY.test(from ?? '') || !DAY.test(to ?? '') || from > to) {
    throw new UsageReportError(
      'validation',
      'The report needs a start date on or before its end date.',
    );
  }

  let query = supabase.rpc('get_usage_report', {
    p_start_date: from,
    p_end_date: to,
    p_office_id: officeId || null,
  });
  if (signal) query = query.abortSignal(signal);

  const { data, error } = await query;
  if (error) throw reportError(error);

  return (data ?? []).map(mapUsageRow);
}

/** Column order and labels shared by the screen, the CSV and the PDF. */
export const USAGE_COLUMNS = [
  ['officeName', 'Office'],
  ['logged', 'Logged'],
  ['released', 'Released to owner'],
  ['paidToFinder', 'Paid to finder'],
  ['held', 'Held now'],
];

const COUNT_KEYS = USAGE_COLUMNS.slice(1).map(([key]) => key);

export function usageTotals(rows) {
  return Object.fromEntries(
    COUNT_KEYS.map((key) => [
      key,
      (rows ?? []).reduce((sum, row) => sum + row[key], 0),
    ]),
  );
}

/** The one table every view renders, as strings: head, body and a totals row. */
export function usageReportTable(rows) {
  const list = rows ?? [];
  const totals = usageTotals(list);
  return {
    head: USAGE_COLUMNS.map(([, label]) => label),
    body: list.map((row) => USAGE_COLUMNS.map(([key]) => String(row[key]))),
    foot: ['Total', ...COUNT_KEYS.map((key) => String(totals[key]))],
  };
}

const MANILA_STAMP = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Manila',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** "YYYY-MM-DD HH:mm" on the campus clock. */
export function manilaStamp(date = new Date()) {
  const part = Object.fromEntries(
    MANILA_STAMP.formatToParts(date).map(({ type, value }) => [type, value]),
  );
  return `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}`;
}

/** Label/value lines that head both exports, so a file explains itself. */
export function usageReportSummary({ from, to, scopeLabel, generatedAt = new Date() }) {
  return [
    ['Date range', `${from} to ${to} (Asia/Manila)`],
    ['Offices', scopeLabel],
    ['Generated', `${manilaStamp(generatedAt)} (Asia/Manila)`],
    ['Held now', 'Items in custody when the report was generated'],
  ];
}

export function usageReportFilename({ from, to }, extension) {
  return `usage-report-${from}_to_${to}.${extension}`;
}

export function buildUsageReportCsv(rows, meta) {
  const { head, body, foot } = usageReportTable(rows);
  return csvText([
    ['Usage report'],
    ...usageReportSummary(meta),
    [],
    head,
    ...body,
    foot,
  ]);
}

/**
 * Builds and downloads the PDF. jsPDF is imported here, on demand, so its
 * chunk loads only when someone exports and never on the public pages.
 */
export async function exportUsageReportPdf(rows, meta) {
  const [{ jsPDF }, { autoTable }] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ]);
  const { head, body, foot } = usageReportTable(rows);
  const summary = usageReportSummary(meta);
  const margin = 40;
  const lineHeight = 14;

  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  doc.setFontSize(16);
  doc.text('Usage report', margin, 48);
  doc.setFontSize(10);
  summary.forEach(([label, value], index) => {
    doc.text(`${label}: ${value}`, margin, 70 + index * lineHeight);
  });

  // Greyscale so the file prints cleanly; PDF colours are not theme tokens.
  autoTable(doc, {
    startY: 70 + summary.length * lineHeight + 8,
    margin: { left: margin, right: margin },
    head: [head],
    body,
    foot: [foot],
    showFoot: 'lastPage',
    styles: { fontSize: 10 },
    headStyles: { fillColor: [235, 235, 235], textColor: 20 },
    footStyles: { fillColor: [235, 235, 235], textColor: 20 },
    columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' } },
  });

  doc.save(usageReportFilename(meta, 'pdf'));
}
