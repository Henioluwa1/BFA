jest.mock('../src/db/pool', () => ({
  query: jest.fn(),
}));

jest.mock('../src/core/audit/audit.service', () => ({
  record: jest.fn().mockResolvedValue(true),
}));

const pool = require('../src/db/pool');
const AuditService = require('../src/core/audit/audit.service');
const OperationsAnalyticsService = require('../src/modules/analytics/operationsAnalytics.service');

describe('Stage 2.8 Operations Analytics & Management Reporting', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('Enforces role access matrix: blocks AGENT, restricts STAFF & RECEPTIONIST', async () => {
    await expect(
      OperationsAnalyticsService.getExecutiveDashboard({}, { id: 9, role: 'AGENT' })
    ).rejects.toThrow(/not authorized/);

    await expect(
      OperationsAnalyticsService.getFrontOfficeDashboard({}, { id: 9, role: 'AGENT' })
    ).rejects.toThrow(/not authorized/);

    await expect(
      OperationsAnalyticsService.getExecutiveDashboard({}, { id: 5, role: 'STAFF', propertyId: 1 })
    ).rejects.toThrow(/not authorized/);

    await expect(
      OperationsAnalyticsService.getFinancialCostAnalytics({}, { id: 4, role: 'RECEPTIONIST', propertyId: 1 })
    ).rejects.toThrow(/not authorized/);

    await expect(
      OperationsAnalyticsService.exportManagementReport({ reportType: 'executive', format: 'pdf' }, { id: 5, role: 'STAFF', propertyId: 1 })
    ).rejects.toThrow(/not authorized/);
  });

  test('Enforces property scope for MANAGER and OPERATIONS_MANAGER', async () => {
    await expect(
      OperationsAnalyticsService.getExecutiveDashboard({ propertyId: 2 }, { id: 3, role: 'OPERATIONS_MANAGER', propertyId: 1 })
    ).rejects.toThrow(/outside your assigned scope/);

    await expect(
      OperationsAnalyticsService.getHousekeepingAnalytics({ propertyId: 3 }, { id: 3, role: 'MANAGER', propertyId: 1 })
    ).rejects.toThrow(/outside your assigned scope/);
  });

  test('OWNER receives anonymized workforce performance without private userId/name', async () => {
    pool.query
      .mockResolvedValueOnce([[{ employee_id: 4, user_id: 5, job_title: 'Technician', employment_status: 'ACTIVE', name: 'David Kalu', role: 'STAFF' }]])
      .mockResolvedValueOnce([[{ employee_id: 4, scheduled_shifts: 3 }]])
      .mockResolvedValueOnce([[{ employee_id: 4, attendance_days: 2 }]])
      .mockResolvedValueOnce([[{ assigned_user_id: 5, hk_assigned: 2, hk_completed: 2 }]])
      .mockResolvedValueOnce([[{ assigned_to_id: 5, maint_assigned: 1, maint_resolved: 0 }]]);

    const res = await OperationsAnalyticsService.getWorkforceAnalytics({}, { id: 1, role: 'OWNER' });
    expect(res.totalActiveStaff).toBe(1);
    expect(res.staff[0].name).toBeUndefined();
    expect(res.staff[0].userId).toBeUndefined();
    expect(res.staff[0].label).toMatch(/Staff #1/);
    expect(res.staff[0].tasksAssigned).toBe(3);
    expect(res.staff[0].tasksCompleted).toBe(2);
  });

  test('Handles empty datasets safely without NaN or division-by-zero', async () => {
    pool.query.mockResolvedValue([[]]);
    const exec = await OperationsAnalyticsService.getExecutiveDashboard({ preset: 'today' }, { id: 2, role: 'ADMIN' });
    expect(exec.apartments.occupancyRatePct).toBe(0);

    const fin = await OperationsAnalyticsService.getFinancialCostAnalytics({ preset: 'this_month' }, { id: 2, role: 'ADMIN' });
    expect(fin.costPerOccupiedUnit).toBeNull();
    expect(fin.costPerCompletedTurnover).toBeNull();
  });

  test('exportManagementReport generates valid PDF & CSV and records audit log', async () => {
    pool.query.mockResolvedValue([[]]);
    const pdfOut = await OperationsAnalyticsService.exportManagementReport(
      { reportType: 'executive', format: 'pdf', preset: 'this_month' },
      { id: 2, email: 'admin@bfa.com', role: 'ADMIN' }
    );
    expect(pdfOut.contentType).toBe('application/pdf');
    expect(pdfOut.buffer.slice(0, 4).toString('ascii')).toBe('%PDF');
    expect(AuditService.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'MANAGEMENT_REPORT_EXPORTED' }));

    const csvOut = await OperationsAnalyticsService.exportManagementReport(
      { reportType: 'executive', format: 'csv', preset: 'this_month' },
      { id: 2, email: 'admin@bfa.com', role: 'ADMIN' }
    );
    expect(csvOut.contentType).toBe('text/csv');
    expect(csvOut.buffer.toString('utf8')).toContain('"Report Type","EXECUTIVE"');
  });
});
