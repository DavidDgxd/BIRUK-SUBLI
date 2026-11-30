import { beforeEach, describe, expect, it, vi } from 'vitest';

const { rpc, autoTable, pdfDoc } = vi.hoisted(() => ({
  rpc: vi.fn(),
  autoTable: vi.fn(),
  pdfDoc: { setFontSize: vi.fn(), text: vi.fn(), save: vi.fn() },
}));

vi.mock('./supabase.js', () => ({ supabase: { rpc } }));
vi.mock('jspdf', () => ({ jsPDF: vi.fn(() => pdfDoc) }));
vi.mock('jspdf-autotable', () => ({ autoTable }));

import {
  buildUsageReportCsv,
  defaultUsageRange,
  exportUsageReportPdf,
  fetchUsageReport,
  listOfficeHeldCounts,
  manilaStamp,
  usageReportFilename,
  usageReportTable,
} from './usageReport.js';

function resolvedRpc({ data = [], error = null } = {}) {
  return { abortSignal: vi.fn().mockResolvedValue({ data, error }) };
}

describe('listOfficeHeldCounts', () => {
  beforeEach(() => {
    rpc.mockReset();
  });

  it('maps each office to its current held count', async () => {
    rpc.mockReturnValue(
      resolvedRpc({
        data: [
          { office_id: 'UB_SECURITY', items_currently_held: 3 },
          { office_id: 'UB_INFO_DESK', items_currently_held: '0' },
        ],
      }),
    );
    const signal = new AbortController().signal;

    await expect(listOfficeHeldCounts({ signal })).resolves.toEqual(
      new Map([
        ['UB_SECURITY', 3],
        ['UB_INFO_DESK', 0],
      ]),
    );

    expect(rpc).toHaveBeenCalledWith('get_usage_report', {
      p_start_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      p_end_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      p_office_id: null,
    });
    const args = rpc.mock.calls[0][1];
    expect(args.p_end_date).toBe(args.p_start_date);
  });

  it('asks for the Manila calendar day, not the UTC one', async () => {
    // 17:30 UTC on 29 Nov is already 01:30 on 30 Nov in Manila.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-29T17:30:00Z'));
    try {
      rpc.mockReturnValue(resolvedRpc());
      await listOfficeHeldCounts({ signal: new AbortController().signal });
      expect(rpc).toHaveBeenCalledWith('get_usage_report', {
        p_start_date: '2026-11-30',
        p_end_date: '2026-11-30',
        p_office_id: null,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks a non-admin refusal as forbidden', async () => {
    rpc.mockReturnValue(
      resolvedRpc({
        error: { code: '42501', message: 'Only the central admin can view it.' },
      }),
    );

    await expect(
      listOfficeHeldCounts({ signal: new AbortController().signal }),
    ).rejects.toMatchObject({
      name: 'UsageReportError',
      code: 'forbidden',
    });
  });

  it('surfaces any other read failure', async () => {
    rpc.mockReturnValue(
      resolvedRpc({ error: { code: 'XX000', message: 'database unavailable' } }),
    );

    await expect(
      listOfficeHeldCounts({ signal: new AbortController().signal }),
    ).rejects.toMatchObject({
      name: 'UsageReportError',
      code: 'db',
    });
  });
});

const RPC_ROWS = [
  {
    office_id: 'UB_SECURITY',
    office_name: 'University of Baguio Security Office',
    items_logged: 5,
    items_released: '2',
    items_paid_to_finder: 1,
    items_currently_held: 3,
  },
  {
    office_id: 'UB_LIBRARY',
    office_name: 'University of Baguio Library',
    items_logged: 0,
    items_released: 0,
    items_paid_to_finder: null,
    items_currently_held: 0,
  },
];

const META = {
  from: '2026-11-01',
  to: '2026-11-30',
  scopeLabel: 'All offices',
  // 2026-11-29 14:05 in Asia/Manila.
  generatedAt: new Date('2026-11-29T06:05:00Z'),
};

describe('fetchUsageReport', () => {
  beforeEach(() => {
    rpc.mockReset();
  });

  it('sends the range and scope and maps the four counts', async () => {
    rpc.mockReturnValue(resolvedRpc({ data: RPC_ROWS }));

    const rows = await fetchUsageReport(
      { from: '2026-11-01', to: '2026-11-30', officeId: 'UB_SECURITY' },
      { signal: new AbortController().signal },
    );

    expect(rpc).toHaveBeenCalledWith('get_usage_report', {
      p_start_date: '2026-11-01',
      p_end_date: '2026-11-30',
      p_office_id: 'UB_SECURITY',
    });
    expect(rows[0]).toEqual({
      officeId: 'UB_SECURITY',
      officeName: 'University of Baguio Security Office',
      logged: 5,
      released: 2,
      paidToFinder: 1,
      held: 3,
    });
    expect(rows[1].paidToFinder).toBe(0);
  });

  it('sends a null office for all offices', async () => {
    rpc.mockReturnValue(resolvedRpc());
    await fetchUsageReport(
      { from: '2026-11-01', to: '2026-11-01', officeId: '' },
      { signal: new AbortController().signal },
    );
    expect(rpc.mock.calls[0][1].p_office_id).toBeNull();
  });

  it('rejects a reversed or missing range before calling the RPC', async () => {
    for (const range of [
      { from: '2026-11-30', to: '2026-11-01' },
      { from: '', to: '2026-11-01' },
    ]) {
      await expect(fetchUsageReport(range)).rejects.toMatchObject({
        code: 'validation',
      });
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it('maps the RPC refusals', async () => {
    for (const [code, expected] of [
      ['42501', 'forbidden'],
      ['22023', 'validation'],
      ['XX000', 'db'],
    ]) {
      rpc.mockReturnValue(resolvedRpc({ error: { code, message: 'no' } }));
      await expect(
        fetchUsageReport(
          { from: '2026-11-01', to: '2026-11-30' },
          { signal: new AbortController().signal },
        ),
      ).rejects.toMatchObject({ name: 'UsageReportError', code: expected });
    }
  });
});

describe('usage report helpers', () => {
  it('defaults to this campus month so far', () => {
    // 23:30 UTC on Nov 30 is already Dec 1 in Manila.
    expect(defaultUsageRange(new Date('2026-11-30T23:30:00Z'))).toEqual({
      from: '2026-12-01',
      to: '2026-12-01',
    });
  });

  it('stamps times on the Manila clock', () => {
    expect(manilaStamp(META.generatedAt)).toBe('2026-11-29 14:05');
  });

  it('builds one table with a totals row', () => {
    rpc.mockReset();
    const rows = RPC_ROWS.map((row) => ({
      officeId: row.office_id,
      officeName: row.office_name,
      logged: Number(row.items_logged),
      released: Number(row.items_released),
      paidToFinder: Number(row.items_paid_to_finder ?? 0),
      held: Number(row.items_currently_held),
    }));
    expect(usageReportTable(rows)).toEqual({
      head: ['Office', 'Logged', 'Released to owner', 'Paid to finder', 'Held now'],
      body: [
        ['University of Baguio Security Office', '5', '2', '1', '3'],
        ['University of Baguio Library', '0', '0', '0', '0'],
      ],
      foot: ['Total', '5', '2', '1', '3'],
    });
  });

  it('names exports by their date range', () => {
    expect(usageReportFilename(META, 'csv')).toBe(
      'usage-report-2026-11-01_to_2026-11-30.csv',
    );
  });
});

describe('usage report exports', () => {
  const rows = [
    {
      officeId: 'UB_SECURITY',
      officeName: 'University of Baguio Security Office',
      logged: 5,
      released: 2,
      paidToFinder: 1,
      held: 3,
    },
  ];

  beforeEach(() => {
    autoTable.mockReset();
    pdfDoc.save.mockReset();
    pdfDoc.text.mockReset();
  });

  it('writes a self-describing CSV with no office ids', () => {
    const csv = buildUsageReportCsv(rows, META);
    const lines = csv.split('\r\n');
    expect(lines.slice(0, 5)).toEqual([
      'Usage report',
      'Date range,2026-11-01 to 2026-11-30 (Asia/Manila)',
      'Offices,All offices',
      'Generated,2026-11-29 14:05 (Asia/Manila)',
      'Held now,Items in custody when the report was generated',
    ]);
    expect(lines.slice(6, 9)).toEqual([
      'Office,Logged,Released to owner,Paid to finder,Held now',
      'University of Baguio Security Office,5,2,1,3',
      'Total,5,2,1,3',
    ]);
    expect(csv).not.toContain('UB_SECURITY');
  });

  it('puts the same counts in the PDF as in the CSV', async () => {
    await exportUsageReportPdf(rows, META);

    const table = usageReportTable(rows);
    const options = autoTable.mock.calls[0][1];
    expect(autoTable.mock.calls[0][0]).toBe(pdfDoc);
    expect(options.head).toEqual([table.head]);
    expect(options.body).toEqual(table.body);
    expect(options.foot).toEqual([table.foot]);
    expect(pdfDoc.text).toHaveBeenCalledWith(
      'Date range: 2026-11-01 to 2026-11-30 (Asia/Manila)',
      expect.any(Number),
      expect.any(Number),
    );
    expect(pdfDoc.save).toHaveBeenCalledWith(
      'usage-report-2026-11-01_to_2026-11-30.pdf',
    );
  });
});
