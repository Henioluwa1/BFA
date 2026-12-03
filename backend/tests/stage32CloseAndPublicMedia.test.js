jest.mock('../src/db/pool', () => ({
  query: jest.fn(),
}));

jest.mock('../src/core/audit/audit.service', () => ({
  record: jest.fn().mockResolvedValue(true),
}));

jest.mock('../src/modules/accounting/accounting.repository', () => ({
  findAccountById: jest.fn(),
  getTrialBalanceSummary: jest.fn().mockResolvedValue({ isBalanced: true }),
}));

jest.mock('../src/modules/accounting/stage31Operations.service', () => ({
  getAccountingReadiness: jest.fn(),
}));

const pool = require('../src/db/pool');
const AuditService = require('../src/core/audit/audit.service');
const AccountingRepository = require('../src/modules/accounting/accounting.repository');
const Stage31 = require('../src/modules/accounting/stage31Operations.service');
const Stage32 = require('../src/modules/accounting/stage32CloseCompliance.service');

describe('Stage 3.2 Financial Close, Adjustments & Tax Compliance', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('SUPER_ADMIN is completely excluded (403) and OWNER is blocked from ADMIN close/tax mutations', async () => {
    const sa = { id: 1, role: 'SUPER_ADMIN' };
    await expect(Stage32.getCloseDashboard({}, sa)).rejects.toThrow(/not authorized/);
    await expect(Stage32.runPreCloseValidation(4, sa)).rejects.toThrow(/not authorized/);
    await expect(Stage32.closePeriod(4, {}, sa)).rejects.toThrow(/not authorized/);
    await expect(Stage32.reopenPeriod(1, { reason: 'Valid reason' }, sa)).rejects.toThrow(/not authorized/);
    await expect(Stage32.getTaxSummaryReport({}, sa)).rejects.toThrow(/not authorized/);

    const owner = { id: 7, role: 'OWNER' };
    await expect(Stage32.closePeriod(4, {}, owner)).rejects.toThrow(/not authorized/);
    await expect(Stage32.upsertTaxConfig({ taxCode: 'VAT_NG', taxName: 'VAT', ratePct: 7.5 }, owner)).rejects.toThrow(/not authorized/);
  });

  test('Period close blocks closing when pre-close validation fails, and reopen requires mandatory reason', async () => {
    pool.query
      .mockResolvedValueOnce([[{ id: 4, period_name: '2026-12', status: 'OPEN' }]])
      .mockResolvedValueOnce([[{ cnt: 0 }]])
      .mockResolvedValueOnce([[{ id: 10, passed: false }]])
      .mockResolvedValue([[]]);
    Stage31.getAccountingReadiness.mockResolvedValueOnce({
      postedJournalsCount: 0,
      isBalanced: true,
      openingBalancesReconciled: false,
      unresolvedPostingExceptions: 0,
      unreconciledSubledgerCount: 2,
    });

    await expect(
      Stage32.closePeriod(4, {}, { id: 2, email: 'admin@bfa.com', role: 'ADMIN' })
    ).rejects.toThrow(/pre-close validation failed/);

    await expect(
      Stage32.reopenPeriod(1, { reason: 'short' }, { id: 2, email: 'admin@bfa.com', role: 'ADMIN' })
    ).rejects.toThrow(/at least 8 characters/);
  });

  test('Adjustment journal enforces OPEN period & debit=credit balance', async () => {
    pool.query.mockResolvedValueOnce([[{ id: 1, period_name: '2026-09', status: 'CLOSED' }]]);
    await expect(
      Stage32.createAdjustmentJournal(
        { periodId: 1, adjustmentType: 'ACCRUAL', description: 'Accrual', lines: [{ accountId: 21, debit: 100, credit: 0 }, { accountId: 7, debit: 0, credit: 100 }] },
        { id: 2, role: 'ADMIN' }
      )
    ).rejects.toThrow(/CLOSED period/);

    pool.query.mockResolvedValueOnce([[{ id: 4, period_name: '2026-12', status: 'OPEN' }]]);
    AccountingRepository.findAccountById.mockResolvedValue({ id: 21, is_active: true, is_posting_allowed: true });
    await expect(
      Stage32.createAdjustmentJournal(
        { periodId: 4, adjustmentType: 'ACCRUAL', description: 'Unbalanced', lines: [{ accountId: 21, debit: 100, credit: 0 }, { accountId: 7, debit: 0, credit: 50 }] },
        { id: 2, role: 'ADMIN' }
      )
    ).rejects.toThrow(/must balance/);
  });

  test('Tax configuration writes audit log and summary labels estimated basis clearly', async () => {
    pool.query
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[{ id: 1, tax_code: 'VAT_NG', rate_pct: 7.5, is_active: true }]])
      .mockResolvedValue([[]]);

    const saved = await Stage32.upsertTaxConfig(
      { taxCode: 'VAT_NG', taxName: 'VAT', taxType: 'VAT', ratePct: 7.5, appliesTo: 'ACCOMMODATION', isActive: true },
      { id: 2, email: 'admin@bfa.com', role: 'ADMIN' }
    );
    expect(saved.tax_code).toBe('VAT_NG');
    expect(AuditService.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'TAX_CONFIG_SAVED' }));

    pool.query
      .mockResolvedValueOnce([[{ tax_code: 'VAT_NG', tax_name: 'VAT', tax_type: 'VAT', rate_pct: 7.5, applies_to: 'ACCOMMODATION' }]])
      .mockResolvedValueOnce([[{ base_collected: 100000 }]])
      .mockResolvedValueOnce([[{ base_invoiced: 0 }]]);
    const summary = await Stage32.getTaxSummaryReport({}, { id: 7, role: 'OWNER' });
    expect(summary.breakdown[0].estimatedTaxAmount).toBe(7500);
    expect(summary.breakdown[0].basis).toBe('ESTIMATED_FROM_ACTIVE_CONFIG');
  });
});
