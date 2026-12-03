const {
  sanitizeSegment,
  formatPeriodSegment,
  buildDownloadFilename,
  buildContentDisposition,
} = require('../src/core/utils/downloadFilename');

describe('System-Wide Descriptive Download Filename Standard', () => {
  test('buildDownloadFilename formats report titles with month/year, date ranges, and filters cleanly', () => {
    expect(
      buildDownloadFilename({
        title: 'Financial Overview',
        month: 12,
        year: 2026,
        extension: 'pdf',
      })
    ).toBe('Financial_Overview_December_2026.pdf');

    expect(
      buildDownloadFilename({
        title: 'Inventory Stock Movement Report',
        asOfDate: '2026-12-03',
        extension: 'CSV',
      })
    ).toBe('Inventory_Stock_Movement_Report_2026-12-03.csv');

    expect(
      buildDownloadFilename({
        title: 'Workforce Timesheet Report',
        filter: 'Housekeeping / Dept',
        startDate: '2026-11-01',
        endDate: '2026-12-03',
        extension: 'csv',
      })
    ).toBe('Workforce_Timesheet_Report_Housekeeping_Dept_2026-11-01_to_2026-12-03.csv');
  });

  test('buildDownloadFilename preserves official document numbers and sanitizes unsafe OS characters', () => {
    expect(
      buildDownloadFilename({
        title: 'Stay Extension Receipt',
        documentNumber: 'BFA-EXT-0042',
        asOfDate: '2026-12-03',
        extension: 'pdf',
      })
    ).toBe('Stay_Extension_Receipt_BFA-EXT-0042_2026-12-03.pdf');

    expect(sanitizeSegment('Guest: Feedback <2026>?* / Report')).toBe('Guest_Feedback_2026_Report');
    expect(formatPeriodSegment({ period: '2026-12' })).toBe('December_2026');
  });

  test('buildContentDisposition sets both filename and RFC 5987 filename*', () => {
    const header = buildContentDisposition('Financial_Overview_December_2026.pdf', false);
    expect(header).toContain('attachment;');
    expect(header).toContain('filename="Financial_Overview_December_2026.pdf"');
    expect(header).toContain("filename*=UTF-8''Financial_Overview_December_2026.pdf");

    const inlineHeader = buildContentDisposition('Purchase_Order_PO-12_2026-12-03.pdf', true);
    expect(inlineHeader.startsWith('inline;')).toBe(true);
  });
});
