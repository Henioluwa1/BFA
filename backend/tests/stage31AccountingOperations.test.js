jest.mock('../src/db/pool', () => ({
  query: jest.fn(),
}));

jest.mock('../src/core/audit/audit.service', () => ({
  record: jest.fn().mockResolvedValue(true),
}));

jest.mock('../src/modules/accounting/accounting.repository', () => ({
  findAccountById: jest.fn(),
  getTrialBalanceSummary: jest.fn(),
}));

const pool = require('../src/db/pool');
const AccountingRepository = require('../src/modules/accounting/accounting.repository');
const Stage31OperationsService = require('../src/modules/accounting/stage31Operations.service');

describe('Stage 3.1 Accounting Operations, Subledger & Historical Reconciliation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('SUPER_ADMIN is completely excluded (403) and OWNER is blocked from ADMIN-only mutations', async () => {
    const sa = { id: 1, role: 'SUPER_ADMIN' };
    await expect(Stage31OperationsService.getAccountingReadiness({}, sa)).rejects.toThrow(/not authorized/);
    await expect(Stage31OperationsService.runHistoricalScan(sa)).rejects.toThrow(/not authorized/);
    await expect(Stage31OperationsService.listOpeningBalances({}, sa)).rejects.toThrow(/not authorized/);
    await expect(Stage31OperationsService.runSubledgerReconciliation({}, sa)).rejects.toThrow(/not authorized/);

    const owner = { id: 7, role: 'OWNER' };
    await expect(Stage31OperationsService.runHistoricalScan(owner)).rejects.toThrow(/not authorized/);
    await expect(
      Stage31OperationsService.createOpeningBalanceExercise({ periodId: 4, supportingDocNote: 'x', lines: [{}, {}] }, owner)
    ).rejects.toThrow(/not authorized/);
  });

  test('Enforces cross-property isolation for MANAGER', async () => {
    await expect(
      Stage31OperationsService.getAccountingReadiness({ propertyId: 2 }, { id: 3, role: 'MANAGER', propertyId: 1 })
    ).rejects.toThrow(/Cross-property/);
  });

  test('postBalancedSubledgerJournal deduplicates retries, rejects unbalanced lines, and blocks closed periods', async () => {
    pool.query.mockResolvedValueOnce([[{ id: 1, idempotency_key: 'SUBLEDGER:PAYMENT:5', status: 'POSTED', journal_entry_id: 42 }]]);
    const dup = await Stage31OperationsService.postBalancedSubledgerJournal({
      idempotencyKey: 'SUBLEDGER:PAYMENT:5',
      sourceModule: 'PAYMENTS',
      sourceType: 'PAYMENT',
      sourceId: 5,
      entryDate: '2026-12-02',
      description: 'Retry',
      lines: [{ accountId: 2, debit: 100, credit: 0 }, { accountId: 8, debit: 0, credit: 100 }],
      user: { id: 2, role: 'ADMIN' },
    });
    expect(dup.deduplicated).toBe(true);

    pool.query.mockResolvedValueOnce([[]]);
    await expect(
      Stage31OperationsService.postBalancedSubledgerJournal({
        idempotencyKey: 'SUBLEDGER:UNBALANCED:1',
        sourceModule: 'PAYMENTS',
        sourceType: 'PAYMENT',
        sourceId: 6,
        entryDate: '2026-12-02',
        description: 'Unbalanced',
        lines: [{ accountId: 2, debit: 100, credit: 0 }, { accountId: 8, debit: 0, credit: 90 }],
        user: { id: 2, role: 'ADMIN' },
      })
    ).rejects.toThrow(/must balance/);

    pool.query
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[{ id: 1, period_name: '2026-09', status: 'CLOSED' }]]);
    await expect(
      Stage31OperationsService.postBalancedSubledgerJournal({
        idempotencyKey: 'SUBLEDGER:CLOSED:1',
        sourceModule: 'EXPENSES',
        sourceType: 'EXPENSE',
        sourceId: 1,
        entryDate: '2026-09-10',
        description: 'Closed period',
        lines: [{ accountId: 21, debit: 500, credit: 0 }, { accountId: 7, debit: 0, credit: 500 }],
        user: { id: 2, role: 'ADMIN' },
      })
    ).rejects.toThrow(/closed periods is forbidden/);
  });

  test('Opening balance exercise enforces debit=credit and separation of duties', async () => {
    pool.query.mockResolvedValueOnce([[{ id: 1, status: 'SUBMITTED', created_by_id: 2 }]]);
    await expect(
      Stage31OperationsService.reviewOpeningBalanceExercise(1, { action: 'APPROVE' }, { id: 2, role: 'ADMIN' })
    ).rejects.toThrow(/Creator cannot self-approve/);

    pool.query.mockResolvedValueOnce([[{ id: 2, status: 'DRAFT', is_balanced: false }]]);
    await expect(
      Stage31OperationsService.submitOpeningBalanceExercise(2, { id: 2, role: 'ADMIN' })
    ).rejects.toThrow(/must be balanced/);
  });

  test('getAccountingReadiness computes isStatutoryReady=false when incomplete and true only when all criteria pass', async () => {
    AccountingRepository.getTrialBalanceSummary.mockResolvedValue({ isBalanced: true });
    pool.query.mockResolvedValue([[]]);
    const incomplete = await Stage31OperationsService.getAccountingReadiness({}, { id: 2, role: 'ADMIN' });
    expect(incomplete.isStatutoryReady).toBe(false);
    expect(incomplete.postedJournalsCount).toBe(0);

    pool.query
      .mockResolvedValueOnce([[{ cnt: 5 }]]) // posted journals
      .mockResolvedValueOnce([[{ cnt: 1 }]]) // opening balance posted
      .mockResolvedValueOnce([[{ cnt: 0 }]]) // open exceptions
      .mockResolvedValueOnce([[{ cnt: 0 }]]) // unposted expenses
      .mockResolvedValue([[]]);
    const complete = await Stage31OperationsService.getAccountingReadiness({}, { id: 2, role: 'ADMIN' });
    expect(complete.isStatutoryReady).toBe(true);
    expect(complete.postedJournalsCount).toBe(5);
    expect(complete.openingBalancesReconciled).toBe(true);
  });
});
