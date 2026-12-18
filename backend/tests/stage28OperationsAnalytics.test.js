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

  test('Enforces property scope for OPERATIONS_MANAGER while allowing portfolio-wide MANAGER property analytics', async () => {
    await expect(
      OperationsAnalyticsService.getExecutiveDashboard({ propertyId: 2 }, { id: 3, role: 'OPERATIONS_MANAGER', propertyId: 1 })
    ).rejects.toThrow(/outside your assigned scope/);

    await expect(
      OperationsAnalyticsService.getHousekeepingAnalytics({ propertyId: 3 }, { id: 3, role: 'MANAGER', propertyId: 1 })
    ).resolves.toBeDefined();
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

  test('SUPER_ADMIN is blocked (403) from financial analytics & financial exports', async () => {
    const superAdmin = { id: 1, email: 'superadmin@bfa.com', role: 'SUPER_ADMIN' };
    await expect(OperationsAnalyticsService.getFinancialCostAnalytics({}, superAdmin)).rejects.toThrow(/not authorized/);
    await expect(
      OperationsAnalyticsService.exportManagementReport({ reportType: 'financial', format: 'pdf' }, superAdmin)
    ).rejects.toThrow(/not authorized/);
    await expect(
      OperationsAnalyticsService.exportManagementReport({ reportType: 'financial', format: 'csv' }, superAdmin)
    ).rejects.toThrow(/not authorized/);
  });

  test('SUPER_ADMIN executive, property, maintenance & inventory responses contain zero financial figures', async () => {
    pool.query.mockResolvedValue([[]]);
    const superAdmin = { id: 1, email: 'superadmin@bfa.com', role: 'SUPER_ADMIN' };

    const exec = await OperationsAnalyticsService.getExecutiveDashboard({ preset: 'today' }, superAdmin);
    expect(exec.apartments).toBeDefined();
    expect(exec.operations).toBeDefined();
    expect(exec.financials).toBeUndefined();
    expect(exec.reservations?.outstanding_balances).toBeUndefined();

    pool.query.mockResolvedValueOnce([[{ id: 1, name: 'Grand Horizon Tower', code: 'GHT' }]]).mockResolvedValue([[]]);
    const props = await OperationsAnalyticsService.getPropertyComparison({ preset: 'today' }, superAdmin);
    expect(props.properties).toHaveLength(1);
    expect(props.properties[0].propertyName).toBe('Grand Horizon Tower');
    expect(props.properties[0].revenue).toBeUndefined();
    expect(props.properties[0].expenses).toBeUndefined();
    expect(props.properties[0].avgBookingValue).toBeUndefined();
    expect(props.properties[0].inventoryConsumptionCost).toBeUndefined();

    pool.query
      .mockResolvedValueOnce([[{ total_work_orders: 3, open_count: 1, total_maintenance_cost: '50000.00' }]])
      .mockResolvedValueOnce([[{ category: 'PLUMBING', count: 2, cost: '20000.00' }]])
      .mockResolvedValue([[]]);
    const maint = await OperationsAnalyticsService.getMaintenanceAnalytics({ preset: 'today' }, superAdmin);
    expect(maint.summary.total_work_orders).toBe(3);
    expect(maint.summary.total_maintenance_cost).toBeUndefined();
    expect(maint.byCategory[0].cost).toBeUndefined();

    pool.query
      .mockResolvedValueOnce([[{ stocked_skus: 12, stock_valuation: '950000.00' }]])
      .mockResolvedValueOnce([[{ movement_type: 'ISSUE', count: 4, total_qty: '10.00', total_value: '25000.00' }]])
      .mockResolvedValueOnce([[{ alert_type: 'LOW_STOCK', count: 2 }]])
      .mockResolvedValueOnce([[{ status: 'SUBMITTED', count: 1, total: '15000.00' }]])
      .mockResolvedValueOnce([[{ status: 'APPROVED', count: 1, total: '15000.00' }]])
      .mockResolvedValueOnce([[{ grn_count: 1, partial_deliveries: 0, total_received_value: '15000.00' }]])
      .mockResolvedValueOnce([[{ invoice_count: 1, invoiced_total: '15000.00', unposted_invoices_total: '0.00' }]]);
    const inv = await OperationsAnalyticsService.getInventoryProcurementAnalytics({ preset: 'today' }, superAdmin);
    expect(inv.valuation.stocked_skus).toBe(12);
    expect(inv.valuation.stock_valuation).toBeUndefined();
    expect(inv.movementsByType[0].total_value).toBeUndefined();
    expect(inv.purchaseRequests[0].total).toBeUndefined();
    expect(inv.purchaseOrders[0].total).toBeUndefined();
    expect(inv.goodsReceipts.grn_count).toBe(1);
    expect(inv.goodsReceipts.total_received_value).toBeUndefined();
    expect(inv.invoices).toBeUndefined();
  });

  test('ADMIN and OWNER retain financial access with expected figures', async () => {
    pool.query.mockResolvedValue([[]]);
    const adminExec = await OperationsAnalyticsService.getExecutiveDashboard({ preset: 'today' }, { id: 2, role: 'ADMIN' });
    expect(adminExec.financials).toBeDefined();

    const ownerFin = await OperationsAnalyticsService.getFinancialCostAnalytics({ preset: 'today' }, { id: 7, role: 'OWNER' });
    expect(ownerFin).toHaveProperty('cashRevenueCollected');
    expect(ownerFin).toHaveProperty('totalApprovedExpenses');
  });
});
