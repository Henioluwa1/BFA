jest.mock('../src/db/pool', () => ({
  query: jest.fn(),
}));

jest.mock('../src/core/audit/audit.service', () => ({
  record: jest.fn().mockResolvedValue(true),
}));

const pool = require('../src/db/pool');
const AuditService = require('../src/core/audit/audit.service');
const Stage30ControlService = require('../src/modules/financial/stage30Control.service');

describe('Stage 3.0 Financial Management, Accounting & Revenue Control', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('SUPER_ADMIN is completely excluded (403) from all Stage 3.0 financial endpoints & exports', async () => {
    const sa = { id: 1, role: 'SUPER_ADMIN' };
    await expect(Stage30ControlService.getRevenueControl({}, sa)).rejects.toThrow(/not authorized/);
    await expect(Stage30ControlService.listReconciliations({}, sa)).rejects.toThrow(/not authorized/);
    await expect(Stage30ControlService.getReceivablesAgeing({}, sa)).rejects.toThrow(/not authorized/);
    await expect(Stage30ControlService.listPayables({}, sa)).rejects.toThrow(/not authorized/);
    await expect(Stage30ControlService.getCashFlowStatement({}, sa)).rejects.toThrow(/not authorized/);
    await expect(Stage30ControlService.getPropertyPnL({}, sa)).rejects.toThrow(/not authorized/);
    await expect(Stage30ControlService.listBudgets({}, sa)).rejects.toThrow(/not authorized/);
    await expect(Stage30ControlService.generateFinancialReport({}, sa)).rejects.toThrow(/not authorized/);
    await expect(Stage30ControlService.exportFinancialReport({ format: 'pdf' }, sa)).rejects.toThrow(/not authorized/);
  });

  test('Enforces role boundaries (STAFF/RECEPTIONIST/AGENT blocked; OWNER read-only) & property isolation', async () => {
    await expect(Stage30ControlService.getRevenueControl({}, { id: 5, role: 'STAFF', propertyId: 1 })).rejects.toThrow(/not authorized/);
    await expect(Stage30ControlService.getRevenueControl({}, { id: 4, role: 'RECEPTIONIST', propertyId: 1 })).rejects.toThrow(/not authorized/);
    await expect(Stage30ControlService.getRevenueControl({}, { id: 6, role: 'AGENT', agentId: 1 })).rejects.toThrow(/not authorized/);

    await expect(
      Stage30ControlService.reconcilePayment(1, { status: 'MATCHED' }, { id: 7, role: 'OWNER' })
    ).rejects.toThrow(/not authorized/);
    await expect(
      Stage30ControlService.createBudget({ periodType: 'MONTHLY', fiscalYear: 2026, category: 'UTILITIES', allocatedAmount: 50000 }, { id: 7, role: 'OWNER' })
    ).rejects.toThrow(/not authorized/);

    await expect(
      Stage30ControlService.getRevenueControl({ propertyId: 2 }, { id: 3, role: 'MANAGER', propertyId: 1 })
    ).rejects.toThrow(/outside your assigned property/);
  });

  test('Payment reconciliation requires discrepancy reason and resolves discrepancies cleanly', async () => {
    pool.query.mockResolvedValueOnce([[{ id: 10, property_id: 1, amount: 100000, transaction_ref: 'REF-10' }]]);
    await expect(
      Stage30ControlService.reconcilePayment(10, { status: 'DISCREPANCY', discrepancyReason: '' }, { id: 2, role: 'ADMIN' })
    ).rejects.toThrow(/discrepancyReason is required/);

    pool.query
      .mockResolvedValueOnce([[{ id: 10, property_id: 1, amount: 100000, transaction_ref: 'REF-10' }]])
      .mockResolvedValueOnce([[{ id: 1, payment_id: 10, reconciliation_status: 'DISCREPANCY', discrepancy_amount: 5000 }]]);
    const flagged = await Stage30ControlService.reconcilePayment(
      10,
      { status: 'DISCREPANCY', matchedAmount: 95000, discrepancyReason: 'Gateway fee variance' },
      { id: 2, email: 'admin@bfa.com', role: 'ADMIN' }
    );
    expect(flagged.reconciliation_status).toBe('DISCREPANCY');

    pool.query
      .mockResolvedValueOnce([[{ id: 1, payment_id: 10, property_id: 1 }]])
      .mockResolvedValueOnce([[{ id: 1, payment_id: 10, reconciliation_status: 'RESOLVED' }]]);
    const resolved = await Stage30ControlService.resolveDiscrepancy(
      10,
      { resolutionNotes: 'Confirmed bank fee deduction' },
      { id: 2, email: 'admin@bfa.com', role: 'ADMIN' }
    );
    expect(resolved.reconciliation_status).toBe('RESOLVED');
  });

  test('Accounts Payable prevents over-payment and duplicate paymentReference', async () => {
    pool.query.mockResolvedValueOnce([[{ id: 5, supplier_id: 1, property_id: 1, invoiced_amount: 50000, paid_so_far: 30000 }]]);
    await expect(
      Stage30ControlService.recordInvoicePayment(5, { amount: 25000, paymentReference: 'PAY-DUP-1' }, { id: 2, role: 'ADMIN' })
    ).rejects.toThrow(/exceeds remaining payable/);

    pool.query
      .mockResolvedValueOnce([[{ id: 5, supplier_id: 1, property_id: 1, invoiced_amount: 50000, paid_so_far: 30000 }]])
      .mockResolvedValueOnce([[{ id: 99 }]]); // duplicate reference
    await expect(
      Stage30ControlService.recordInvoicePayment(5, { amount: 20000, paymentReference: 'PAY-DUP-1' }, { id: 2, role: 'ADMIN' })
    ).rejects.toThrow(/Duplicate paymentReference/);
  });

  test('Budget approval enforces separation of duties (no self-approval) and exports PDF/CSV with audit log', async () => {
    pool.query.mockResolvedValueOnce([[{ id: 12, created_by_id: 2, status: 'PENDING_APPROVAL' }]]);
    await expect(
      Stage30ControlService.reviewBudget(12, { action: 'APPROVE' }, { id: 2, role: 'ADMIN' })
    ).rejects.toThrow(/cannot approve or reject a budget you created/);

    pool.query.mockResolvedValue([[]]);
    const pdfOut = await Stage30ControlService.exportFinancialReport(
      { reportType: 'monthly_management', format: 'pdf' },
      { id: 7, email: 'owner@bfa.com', role: 'OWNER' }
    );
    expect(pdfOut.contentType).toBe('application/pdf');
    expect(pdfOut.buffer.slice(0, 4).toString('ascii')).toBe('%PDF');
    expect(AuditService.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'STAGE30_FINANCIAL_REPORT_EXPORTED' }));
  });
});
