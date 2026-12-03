const crypto = require('crypto');
const pool = require('../../db/pool');
const AuditService = require('../../core/audit/audit.service');
const AccountingRepository = require('./accounting.repository');
const Stage31OperationsService = require('./stage31Operations.service');
const { toMinorUnits, toDecimalNumber } = require('./accounting.math');
const {
  ValidationError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
} = require('../../core/errors/apiError');

const VIEW_ROLES = ['OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];
const ADMIN_ONLY = ['ADMIN'];

function rowsOf(res) {
  if (!res) return [];
  if (Array.isArray(res)) {
    if (Array.isArray(res[0])) return res[0];
    return res;
  }
  if (Array.isArray(res.rows)) return res.rows;
  return [];
}

class Stage32CloseComplianceService {
  static enforceRole(user, allowed = VIEW_ROLES, label = 'access financial close') {
    const role = String(user?.role || '').toUpperCase();
    if (role === 'SUPER_ADMIN' || !allowed.includes(role)) {
      throw new ForbiddenError(`Access denied: Role '${role}' is not authorized to ${label}.`);
    }
    return role;
  }

  // ─── 1. FINANCIAL CLOSE DASHBOARD & PRE-CLOSE VALIDATION ─────────────────
  static async getCloseDashboard(query, user) {
    this.enforceRole(user, VIEW_ROLES, 'view financial close dashboard');
    const [periodsRes, draftJeRes, readiness, checklistsRes, taxRes] = await Promise.all([
      pool.query('SELECT * FROM accounting_periods ORDER BY start_date DESC'),
      pool.query(`SELECT id, journal_number, period_id, entry_type, entry_date, description, total_debit, status FROM journal_entries WHERE status IN ('DRAFT', 'SUBMITTED', 'APPROVED') ORDER BY created_at DESC LIMIT 25`),
      Stage31OperationsService.getAccountingReadiness(query, user),
      pool.query('SELECT * FROM period_close_checklists ORDER BY checked_at DESC LIMIT 15'),
      pool.query('SELECT * FROM tax_configurations ORDER BY id ASC'),
    ]);

    return {
      periods: rowsOf(periodsRes),
      pendingJournals: rowsOf(draftJeRes),
      readiness,
      recentChecklists: rowsOf(checklistsRes),
      taxConfigurations: rowsOf(taxRes),
    };
  }

  static async runPreCloseValidation(periodId, user, req = null) {
    const role = this.enforceRole(user, ADMIN_ONLY, 'run period pre-close validation');
    const pRows = rowsOf(await pool.query('SELECT * FROM accounting_periods WHERE id = ?', [periodId]));
    if (!pRows.length) throw new NotFoundError(`Accounting period #${periodId} not found.`);
    const period = pRows[0];

    const [unpostedRes, readiness] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS cnt FROM journal_entries WHERE period_id = ? AND status IN ('DRAFT', 'SUBMITTED', 'APPROVED')`, [periodId]),
      Stage31OperationsService.getAccountingReadiness({}, user),
    ]);

    const unpostedJournals = Number(rowsOf(unpostedRes)[0]?.cnt || 0);
    const passed =
      unpostedJournals === 0 &&
      readiness.unresolvedPostingExceptions === 0 &&
      readiness.unreconciledSubledgerCount === 0 &&
      readiness.openingBalancesReconciled &&
      readiness.isBalanced &&
      readiness.postedJournalsCount > 0;

    const checklist = rowsOf(
      await pool.query(
        `INSERT INTO period_close_checklists
          (period_id, unposted_journals_count, open_exceptions_count, unreconciled_subledgers_count, opening_balances_ok, trial_balance_ok, passed, checked_by_id, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        [
          periodId,
          unpostedJournals,
          readiness.unresolvedPostingExceptions,
          readiness.unreconciledSubledgerCount,
          readiness.openingBalancesReconciled,
          readiness.isBalanced,
          passed,
          user.id,
          passed ? 'All pre-close accounting checks passed.' : 'Pre-close validation blocked: unresolved items or incomplete ledger.',
        ]
      )
    )[0];

    await pool.query(
      `UPDATE accounting_periods SET pre_close_checked_at = CURRENT_TIMESTAMP, pre_close_passed = ? WHERE id = ?`,
      [passed, periodId]
    );

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'PERIOD_PRE_CLOSE_VALIDATED',
      entityType: 'accounting_period',
      entityId: periodId,
      newValues: { passed, unpostedJournals, unreconciledSubledgers: readiness.unreconciledSubledgerCount },
    }).catch(() => {});

    return { period, checklist, passed };
  }

  static async closePeriod(periodId, { closeNotes }, user, req = null) {
    const role = this.enforceRole(user, ADMIN_ONLY, 'close accounting period');
    const validation = await this.runPreCloseValidation(periodId, user, req);
    if (validation.period.status === 'CLOSED') {
      throw new ConflictError(`Accounting period '${validation.period.period_name}' is already CLOSED.`);
    }
    if (!validation.passed) {
      throw new ConflictError(
        `Cannot close period '${validation.period.period_name}': pre-close validation failed (unposted journals, unreconciled subledgers, or missing opening balances).`
      );
    }

    const updated = rowsOf(
      await pool.query(
        `UPDATE accounting_periods
         SET status = 'CLOSED', close_approved_by_id = ?, close_approved_at = CURRENT_TIMESTAMP, close_notes = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? RETURNING *`,
        [user.id, closeNotes || 'Closed after passing pre-close validation.', periodId]
      )
    )[0];

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'ACCOUNTING_PERIOD_CLOSED',
      entityType: 'accounting_period',
      entityId: periodId,
      newValues: { periodName: updated.period_name, status: 'CLOSED' },
    }).catch(() => {});

    return updated;
  }

  static async reopenPeriod(periodId, { reason }, user, req = null) {
    const role = this.enforceRole(user, ADMIN_ONLY, 'reopen accounting period');
    if (!reason || String(reason).trim().length < 8) {
      throw new ValidationError('A mandatory reopening reason (at least 8 characters) is required.');
    }
    const pRows = rowsOf(await pool.query('SELECT * FROM accounting_periods WHERE id = ?', [periodId]));
    if (!pRows.length) throw new NotFoundError(`Accounting period #${periodId} not found.`);
    if (pRows[0].status !== 'CLOSED') {
      throw new ConflictError(`Accounting period '${pRows[0].period_name}' is '${pRows[0].status}', not CLOSED.`);
    }

    const updated = rowsOf(
      await pool.query(
        `UPDATE accounting_periods
         SET status = 'OPEN', pre_close_passed = FALSE, close_notes = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? RETURNING *`,
        [`REOPENED: ${String(reason).trim()}`, periodId]
      )
    )[0];

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'ACCOUNTING_PERIOD_REOPENED',
      entityType: 'accounting_period',
      entityId: periodId,
      newValues: { periodName: updated.period_name, reason: String(reason).trim() },
    }).catch(() => {});

    return updated;
  }

  // ─── 2. CONTROLLED FINANCIAL ADJUSTMENTS ────────────────────────────────
  static async createAdjustmentJournal({ periodId, propertyId, adjustmentType, entryDate, description, lines }, user, req = null) {
    const role = this.enforceRole(user, ADMIN_ONLY, 'create financial adjustment journal');
    if (!periodId || !adjustmentType || !description || !Array.isArray(lines) || lines.length < 2) {
      throw new ValidationError('periodId, adjustmentType, description, and at least 2 lines are required.');
    }

    const pRows = rowsOf(await pool.query('SELECT * FROM accounting_periods WHERE id = ?', [periodId]));
    if (!pRows.length) throw new NotFoundError(`Accounting period #${periodId} not found.`);
    if (pRows[0].status !== 'OPEN') {
      throw new ConflictError(`Cannot create adjustment in ${pRows[0].status} period '${pRows[0].period_name}'.`);
    }

    let totalDebitCents = 0n;
    let totalCreditCents = 0n;
    for (const l of lines) {
      const acc = await AccountingRepository.findAccountById(l.accountId);
      if (!acc || !acc.is_active || !acc.is_posting_allowed) {
        throw new ValidationError(`Invalid or non-posting accountId #${l.accountId}.`);
      }
      totalDebitCents += toMinorUnits(l.debit || 0, 'Debit');
      totalCreditCents += toMinorUnits(l.credit || 0, 'Credit');
    }
    if (totalDebitCents <= 0n || totalDebitCents !== totalCreditCents) {
      throw new ValidationError('Adjustment journal must balance (total debits must equal total credits > 0).');
    }

    const jeNumber = `ADJ-${String(entryDate || new Date().toISOString().slice(0, 10)).replace(/-/g, '')}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const totalAmount = toDecimalNumber(totalDebitCents);

    const je = rowsOf(
      await pool.query(
        `INSERT INTO journal_entries
          (journal_number, period_id, property_id, entry_date, entry_type, source_module, reference, description, total_debit, total_credit, status, created_by_id)
         VALUES (?, ?, ?, ?, 'ADJUSTMENT', 'STAGE32_CLOSE', ?, ?, ?, ?, 'DRAFT', ?) RETURNING *`,
        [jeNumber, periodId, propertyId || null, String(entryDate || new Date().toISOString().slice(0, 10)).slice(0, 10), String(adjustmentType).toUpperCase(), description, totalAmount, totalAmount, user.id]
      )
    )[0];

    for (let i = 0; i < lines.length; i++) {
      await pool.query(
        `INSERT INTO journal_entry_lines (journal_entry_id, line_number, account_id, property_id, debit, credit, description)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [je.id, i + 1, lines[i].accountId, propertyId || null, Number(lines[i].debit || 0), Number(lines[i].credit || 0), lines[i].description || description]
      );
    }

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'ADJUSTMENT_JOURNAL_CREATED',
      entityType: 'journal_entry',
      entityId: je.id,
      newValues: { journalNumber: jeNumber, adjustmentType, totalAmount },
    }).catch(() => {});

    return je;
  }

  // ─── 3. TAX & STATUTORY COMPLIANCE ──────────────────────────────────────
  static async listTaxConfigs(user) {
    this.enforceRole(user, VIEW_ROLES, 'view tax configurations');
    const taxes = rowsOf(await pool.query('SELECT * FROM tax_configurations ORDER BY id ASC'));
    return { taxes };
  }

  static async upsertTaxConfig({ taxCode, taxName, taxType, ratePct, appliesTo, isActive, liabilityAccountId }, user, req = null) {
    const role = this.enforceRole(user, ADMIN_ONLY, 'configure tax rates');
    if (!taxCode || !taxName || ratePct === undefined) {
      throw new ValidationError('taxCode, taxName, and ratePct are required.');
    }
    const cleanCode = String(taxCode).toUpperCase().trim();
    const prevRows = rowsOf(await pool.query('SELECT * FROM tax_configurations WHERE tax_code = ?', [cleanCode]));

    const saved = rowsOf(
      await pool.query(
        `INSERT INTO tax_configurations (tax_code, tax_name, tax_type, rate_pct, applies_to, is_active, liability_account_id, created_by_id, updated_by_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (tax_code) DO UPDATE SET
           tax_name = EXCLUDED.tax_name,
           tax_type = EXCLUDED.tax_type,
           rate_pct = EXCLUDED.rate_pct,
           applies_to = EXCLUDED.applies_to,
           is_active = EXCLUDED.is_active,
           liability_account_id = EXCLUDED.liability_account_id,
           updated_by_id = EXCLUDED.updated_by_id,
           updated_at = CURRENT_TIMESTAMP
         RETURNING *`,
        [cleanCode, taxName, String(taxType || 'VAT').toUpperCase(), Number(ratePct), String(appliesTo || 'ACCOMMODATION').toUpperCase(), Boolean(isActive), liabilityAccountId || null, user.id, user.id]
      )
    )[0];

    await pool.query(
      `INSERT INTO tax_configuration_audit_logs (tax_config_id, action, previous_values, new_values, actor_id, actor_role)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [saved.id, prevRows.length ? 'UPDATED' : 'CREATED', JSON.stringify(prevRows[0] || null), JSON.stringify(saved), user.id, role]
    );

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'TAX_CONFIG_SAVED',
      entityType: 'tax_configuration',
      entityId: saved.id,
      newValues: { taxCode: cleanCode, ratePct: saved.rate_pct, isActive: saved.is_active },
    }).catch(() => {});

    return saved;
  }

  static async getTaxSummaryReport(query, user) {
    this.enforceRole(user, VIEW_ROLES, 'view tax summary report');
    const [taxesRes, payRes, invRes] = await Promise.all([
      pool.query('SELECT * FROM tax_configurations WHERE is_active = TRUE ORDER BY id ASC'),
      pool.query(`SELECT COALESCE(SUM(GREATEST(0, amount - COALESCE(refund_amount, 0))), 0)::numeric(14,2) AS base_collected FROM payment_transactions WHERE status IN ('SUCCESS', 'PARTIALLY_REFUNDED')`),
      pool.query(`SELECT COALESCE(SUM(invoiced_amount), 0)::numeric(14,2) AS base_invoiced FROM procurement_supplier_invoices WHERE status != 'CANCELLED'`),
    ]);

    const activeTaxes = rowsOf(taxesRes);
    const baseCollected = Number(rowsOf(payRes)[0]?.base_collected || 0);
    const baseInvoiced = Number(rowsOf(invRes)[0]?.base_invoiced || 0);

    const breakdown = activeTaxes.map((t) => {
      const rate = Number(t.rate_pct || 0);
      const taxableBase = t.applies_to === 'SUPPLIER_INVOICES' ? baseInvoiced : baseCollected;
      const estimatedTax = Number(((taxableBase * rate) / 100).toFixed(2));
      return {
        taxCode: t.tax_code,
        taxName: t.tax_name,
        taxType: t.tax_type,
        ratePct: rate,
        appliesTo: t.applies_to,
        taxableBase,
        estimatedTaxAmount: estimatedTax,
        basis: 'ESTIMATED_FROM_ACTIVE_CONFIG',
      };
    });

    return {
      activeTaxCount: activeTaxes.length,
      breakdown,
      complianceDisclaimer:
        activeTaxes.length === 0
          ? 'No active tax rates configured. Estimated tax liabilities are 0.00 until authorised financial administrators enable applicable tax rates.'
          : 'Estimated tax figures are derived from active configurable tax rates and settled/invoiced bases; verify against posted tax liability ledger accounts before statutory filing.',
    };
  }
}

module.exports = Stage32CloseComplianceService;
