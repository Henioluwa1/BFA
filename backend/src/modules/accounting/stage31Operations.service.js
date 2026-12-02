const crypto = require('crypto');
const pool = require('../../db/pool');
const AuditService = require('../../core/audit/audit.service');
const AccountingRepository = require('./accounting.repository');
const PostingBridgeRepository = require('./postingBridge.repository');
const { toMinorUnits, toDecimalNumber } = require('./accounting.math');
const {
  ValidationError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
} = require('../../core/errors/apiError');

const VIEW_ROLES = ['OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];
const MANAGE_ROLES = ['ADMIN'];
const APPROVE_ROLES = ['ADMIN', 'OWNER'];

function rowsOf(res) {
  if (!res) return [];
  if (Array.isArray(res)) {
    if (Array.isArray(res[0])) return res[0];
    return res;
  }
  if (Array.isArray(res.rows)) return res.rows;
  return [];
}

function toIsoDate(val) {
  if (!val) return null;
  if (val instanceof Date && !Number.isNaN(val.getTime())) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

class Stage31OperationsService {
  static enforceRole(user, allowed = VIEW_ROLES, label = 'access accounting operations') {
    const role = String(user?.role || '').toUpperCase();
    if (role === 'SUPER_ADMIN' || !allowed.includes(role)) {
      throw new ForbiddenError(`Access denied: Role '${role}' is not authorized to ${label}.`);
    }
    return role;
  }

  static resolvePropertyScope(user, requestedPropertyId) {
    const role = this.enforceRole(user);
    if (['ADMIN', 'OWNER'].includes(role)) {
      if (requestedPropertyId && requestedPropertyId !== 'all') {
        const pid = parseInt(requestedPropertyId, 10);
        if (!Number.isInteger(pid) || pid < 1) throw new ValidationError('Invalid propertyId.');
        return pid;
      }
      return null;
    }
    if (!user?.propertyId) throw new ForbiddenError('Access denied: User has no assigned property.');
    const ownId = parseInt(user.propertyId, 10);
    if (requestedPropertyId && requestedPropertyId !== 'all' && parseInt(requestedPropertyId, 10) !== ownId) {
      throw new ForbiddenError('Access denied: Cross-property accounting access is forbidden.');
    }
    return ownId;
  }

  // ─── 1. IDEMPOTENT SUBLEDGER POSTING HELPER (Balances & Period-Checked) ──
  static async postBalancedSubledgerJournal({
    idempotencyKey,
    sourceModule,
    sourceType,
    sourceId,
    sourceReference,
    propertyId,
    entryDate,
    description,
    lines,
    user,
    req = null,
  }) {
    const role = this.enforceRole(user, ['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'], 'post subledger journal');
    const cleanDate = String(entryDate || new Date().toISOString()).slice(0, 10);

    // 1. Idempotency check
    const existing = rowsOf(
      await pool.query('SELECT * FROM accounting_subledger_posting_records WHERE idempotency_key = ?', [idempotencyKey])
    );
    if (existing.length && existing[0].status === 'POSTED') {
      return { deduplicated: true, record: existing[0] };
    }

    // 2. Validate Debit === Credit in minor units
    let totalDebitCents = 0n;
    let totalCreditCents = 0n;
    for (const l of lines) {
      totalDebitCents += toMinorUnits(l.debit || 0, 'Debit');
      totalCreditCents += toMinorUnits(l.credit || 0, 'Credit');
    }
    if (totalDebitCents <= 0n || totalDebitCents !== totalCreditCents) {
      throw new ValidationError('Journal lines must balance (total debits must equal total credits > 0).');
    }

    // 3. Validate OPEN accounting period for entryDate (never silently move to another period!)
    const periodRows = rowsOf(
      await pool.query(
        `SELECT * FROM accounting_periods WHERE ?::date BETWEEN start_date AND end_date LIMIT 1`,
        [cleanDate]
      )
    );
    if (!periodRows.length) {
      throw new ValidationError(`No accounting period configured for posting date ${cleanDate}.`);
    }
    const period = periodRows[0];
    if (period.status !== 'OPEN') {
      throw new ConflictError(`Accounting period '${period.period_name}' is ${period.status}; posting into closed periods is forbidden.`);
    }

    // 4. Transactional create + post journal + GL lines + subledger_posting_records
    const conn = typeof pool.getConnection === 'function' ? await pool.getConnection() : null;
    const run = async (sql, params = []) => (conn ? (await conn.query(sql, params))[0] : rowsOf(await pool.query(sql, params)));

    let je;
    let rec;
    try {
      if (conn) await conn.beginTransaction();

      const jeNumber = `JE-${cleanDate.replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const totalAmount = toDecimalNumber(totalDebitCents);

      const jeRows = await run(
        `INSERT INTO journal_entries
          (journal_number, period_id, property_id, entry_date, entry_type, source_module, source_id, reference, description,
           total_debit, total_credit, status, created_by_id, approved_by_id, approved_at, posted_by_id, posted_at)
         VALUES (?, ?, ?, ?, 'AUTO_POSTING', ?, ?, ?, ?, ?, ?, 'POSTED', ?, ?, CURRENT_TIMESTAMP, ?, CURRENT_TIMESTAMP)
         RETURNING *`,
        [jeNumber, period.id, propertyId || null, cleanDate, sourceModule, sourceId, sourceReference, description, totalAmount, totalAmount, user.id, user.id, user.id]
      );
      je = jeRows[0];

      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        await run(
          `INSERT INTO journal_entry_lines (journal_entry_id, line_number, account_id, property_id, debit, credit, description)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [je.id, i + 1, l.accountId, propertyId || null, l.debit || 0, l.credit || 0, l.description || description]
        );
        await run(
          `INSERT INTO general_ledger_entries (journal_entry_id, account_id, period_id, property_id, posting_date, debit, credit, description)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [je.id, l.accountId, period.id, propertyId || null, cleanDate, l.debit || 0, l.credit || 0, l.description || description]
        );
      }

      const recRows = await run(
        `INSERT INTO accounting_subledger_posting_records
          (source_module, source_entity_type, source_entity_id, source_event_type, idempotency_key, journal_entry_id, accounting_period_id, property_id, status, amount, service_date, reconciled_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'POSTED', ?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT (idempotency_key) DO UPDATE SET journal_entry_id = EXCLUDED.journal_entry_id, status = 'POSTED', reconciled_at = CURRENT_TIMESTAMP
         RETURNING *`,
        [sourceModule, sourceType, String(sourceId), sourceType, idempotencyKey, je.id, period.id, propertyId || null, totalAmount, cleanDate]
      );
      rec = recRows[0];

      if (conn) await conn.commit();
    } catch (err) {
      if (conn) await conn.rollback().catch(() => {});
      throw err;
    } finally {
      if (conn) conn.release();
    }

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'SUBLEDGER_JOURNAL_POSTED',
      entityType: 'journal_entry',
      entityId: je.id,
      newValues: { idempotencyKey, sourceType, sourceId, journalNumber: je.journal_number },
    }).catch(() => {});

    return { deduplicated: false, record: rec, journalEntry: je };
  }

  // ── Supported Business Event Posting Wrappers ────────────────────────────
  static async postSupplierInvoice(invoiceId, user, req = null) {
    this.enforceRole(user, ['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'], 'post supplier invoice');
    const rows = rowsOf(await pool.query('SELECT * FROM procurement_supplier_invoices WHERE id = ?', [invoiceId]));
    if (!rows.length) throw new NotFoundError(`Supplier invoice #${invoiceId} not found.`);
    const inv = rows[0];
    if (inv.status === 'CANCELLED') throw new ValidationError('Cancelled supplier invoices cannot be posted.');

    const invAsset = await PostingBridgeRepository.findMapping('INVENTORY_ASSET');
    const apTrade = await PostingBridgeRepository.findMapping('ACCOUNTS_PAYABLE_TRADE');
    if (!invAsset?.account_id || !apTrade?.account_id) {
      throw new ValidationError('INVENTORY_ASSET and ACCOUNTS_PAYABLE_TRADE mappings are required.');
    }

    return this.postBalancedSubledgerJournal({
      idempotencyKey: `SUBLEDGER:SUPPLIER_INVOICE:${inv.id}`,
      sourceModule: 'PROCUREMENT',
      sourceType: 'SUPPLIER_INVOICE',
      sourceId: inv.id,
      sourceReference: inv.invoice_number,
      propertyId: inv.property_id,
      entryDate: String(inv.created_at).slice(0, 10),
      description: `Supplier Invoice ${inv.invoice_number}`,
      lines: [
        { accountId: invAsset.account_id, debit: Number(inv.invoiced_amount), credit: 0, description: `Inventory/Supplies via ${inv.invoice_number}` },
        { accountId: apTrade.account_id, debit: 0, credit: Number(inv.invoiced_amount), description: `AP Payable ${inv.invoice_number}` },
      ],
      user,
      req,
    });
  }

  static async postSupplierInvoicePayment(paymentId, user, req = null) {
    this.enforceRole(user, ['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'], 'post supplier invoice payment');
    const rows = rowsOf(await pool.query('SELECT * FROM supplier_invoice_payments WHERE id = ?', [paymentId]));
    if (!rows.length) throw new NotFoundError(`Supplier invoice payment #${paymentId} not found.`);
    const pay = rows[0];

    const apTrade = await PostingBridgeRepository.findMapping('ACCOUNTS_PAYABLE_TRADE');
    const bankAcc = await PostingBridgeRepository.findMapping('PAYMENT_BANK_TRANSFER');
    if (!apTrade?.account_id || !bankAcc?.account_id) {
      throw new ValidationError('ACCOUNTS_PAYABLE_TRADE and PAYMENT_BANK_TRANSFER mappings are required.');
    }

    return this.postBalancedSubledgerJournal({
      idempotencyKey: `SUBLEDGER:SUPPLIER_PAYMENT:${pay.id}`,
      sourceModule: 'PROCUREMENT',
      sourceType: 'SUPPLIER_PAYMENT',
      sourceId: pay.id,
      sourceReference: pay.payment_reference,
      propertyId: pay.property_id,
      entryDate: String(pay.paid_at || pay.created_at).slice(0, 10),
      description: `Supplier Payment ${pay.payment_reference}`,
      lines: [
        { accountId: apTrade.account_id, debit: Number(pay.amount), credit: 0, description: `Settle AP ${pay.payment_reference}` },
        { accountId: bankAcc.account_id, debit: 0, credit: Number(pay.amount), description: `Bank Disbursement ${pay.payment_reference}` },
      ],
      user,
      req,
    });
  }

  static async postInventoryConsumption(movementId, user, req = null) {
    this.enforceRole(user, ['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'], 'post inventory consumption');
    const rows = rowsOf(
      await pool.query(
        `SELECT m.*, s.property_id FROM inventory_ledger_movements m JOIN inventory_stores s ON s.id = m.store_id WHERE m.id = ?`,
        [movementId]
      )
    );
    if (!rows.length) throw new NotFoundError(`Inventory movement #${movementId} not found.`);
    const mov = rows[0];
    if (!['HOUSEKEEPING_CONSUMPTION', 'MAINTENANCE_CONSUMPTION', 'ISSUE'].includes(mov.movement_type)) {
      throw new ValidationError(`Movement type '${mov.movement_type}' is not a consumption event.`);
    }

    const totalCost = Number((Math.abs(Number(mov.quantity_delta || 0)) * Number(mov.unit_cost || 0)).toFixed(2));
    if (totalCost <= 0) throw new ValidationError('Consumption cost must be > 0 to post a journal entry.');

    const consExp = await PostingBridgeRepository.findMapping('INVENTORY_CONSUMPTION');
    const invAsset = await PostingBridgeRepository.findMapping('INVENTORY_ASSET');
    if (!consExp?.account_id || !invAsset?.account_id) {
      throw new ValidationError('INVENTORY_CONSUMPTION and INVENTORY_ASSET mappings are required.');
    }

    return this.postBalancedSubledgerJournal({
      idempotencyKey: `SUBLEDGER:INVENTORY_CONSUMPTION:${mov.id}`,
      sourceModule: 'INVENTORY',
      sourceType: 'INVENTORY_CONSUMPTION',
      sourceId: mov.id,
      sourceReference: mov.reference_code || `MOV-${mov.id}`,
      propertyId: mov.property_id,
      entryDate: String(mov.created_at).slice(0, 10),
      description: `Inventory Consumption (${mov.movement_type})`,
      lines: [
        { accountId: consExp.account_id, debit: totalCost, credit: 0, description: `Consumption ${mov.movement_type}` },
        { accountId: invAsset.account_id, debit: 0, credit: totalCost, description: `Inventory Reduction` },
      ],
      user,
      req,
    });
  }

  static async postStayExtension(extensionId, user, req = null) {
    this.enforceRole(user, ['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'], 'post stay extension');
    const rows = rowsOf(await pool.query('SELECT * FROM stay_extensions WHERE id = ?', [extensionId]));
    if (!rows.length) throw new NotFoundError(`Stay extension #${extensionId} not found.`);
    const ext = rows[0];
    if (!['CONFIRMED', 'PAYMENT_VERIFIED'].includes(ext.status)) {
      throw new ValidationError(`Stay extension #${ext.extension_reference} is '${ext.status}' and not eligible for posting.`);
    }

    const arAcc = await PostingBridgeRepository.findMapping('ACCOUNTS_RECEIVABLE_GUEST');
    const defAcc = await PostingBridgeRepository.findMapping('GUEST_DEFERRED_REVENUE');
    if (!arAcc?.account_id || !defAcc?.account_id) {
      throw new ValidationError('ACCOUNTS_RECEIVABLE_GUEST and GUEST_DEFERRED_REVENUE mappings are required.');
    }

    return this.postBalancedSubledgerJournal({
      idempotencyKey: `SUBLEDGER:STAY_EXTENSION:${ext.id}`,
      sourceModule: 'RESERVATIONS',
      sourceType: 'STAY_EXTENSION',
      sourceId: ext.id,
      sourceReference: ext.extension_reference,
      propertyId: ext.property_id,
      entryDate: String(ext.confirmed_at || ext.updated_at || ext.created_at).slice(0, 10),
      description: `Stay Extension ${ext.extension_reference}`,
      lines: [
        { accountId: arAcc.account_id, debit: Number(ext.extension_total_amount), credit: 0, description: `Extension Receivable ${ext.extension_reference}` },
        { accountId: defAcc.account_id, debit: 0, credit: Number(ext.extension_total_amount), description: `Deferred Extension Revenue ${ext.extension_reference}` },
      ],
      user,
      req,
    });
  }

  // ─── 2. HISTORICAL TRANSACTION RECONCILIATION ────────────────────────────
  static async runHistoricalScan(user, req = null) {
    const role = this.enforceRole(user, MANAGE_ROLES, 'run historical transaction reconciliation scan');

    const [resRows, payRows, expRows, periodRows, postedRows] = await Promise.all([
      pool.query('SELECT id, reservation_code, property_id, status, total_amount, paid_amount, payment_status, created_at FROM reservations ORDER BY id'),
      pool.query('SELECT id, reservation_id, transaction_reference, amount, status, payment_method, created_at FROM payment_transactions ORDER BY id'),
      pool.query('SELECT id, expense_code, property_id, category, amount, status, payment_status, expense_date FROM expenses ORDER BY id'),
      pool.query('SELECT id, period_name, start_date, end_date, status FROM accounting_periods'),
      pool.query(`SELECT source_entity_type AS source_type, source_entity_id AS source_id, journal_entry_id FROM accounting_subledger_posting_records WHERE status = 'POSTED'`),
    ]);

    const periods = rowsOf(periodRows);
    const postedSet = new Map(rowsOf(postedRows).map((r) => [`${r.source_type}:${r.source_id}`, r.journal_entry_id]));
    const payByRes = new Map();
    for (const p of rowsOf(payRows)) {
      const list = payByRes.get(Number(p.reservation_id)) || [];
      list.push(p);
      payByRes.set(Number(p.reservation_id), list);
    }

    const findPeriod = (dateVal) => {
      const d = toIsoDate(dateVal);
      return periods.find((p) => {
        const s = toIsoDate(p.start_date);
        const e = toIsoDate(p.end_date);
        return d >= s && d <= e;
      });
    };

    const items = [];

    // Classify Reservations
    for (const r of rowsOf(resRows)) {
      const key = `RESERVATION:${r.id}`;
      let classification = 'UNSUPPORTED_REQUIRES_REVIEW';
      let evidence = '';
      if (postedSet.has(key)) {
        classification = 'ALREADY_POSTED';
        evidence = `Posted in JE #${postedSet.get(key)}`;
      } else if (r.status === 'CANCELLED') {
        classification = 'CANCELLED_EXCLUDED';
        evidence = `Reservation is CANCELLED; excluded from revenue recognition.`;
      } else {
        const linkedPays = (payByRes.get(Number(r.id)) || []).filter((p) => p.status === 'SUCCESS');
        if (Number(r.paid_amount || 0) > 0 && linkedPays.length === 0) {
          classification = 'UNSUPPORTED_REQUIRES_REVIEW';
          evidence = `paid_amount=${r.paid_amount} & payment_status=${r.payment_status}, but zero SUCCESS payment_transactions exist. Cannot treat as settled cash.`;
        } else {
          classification = 'ELIGIBLE_FOR_POSTING';
          evidence = `Reservation ${r.status} backed by ${linkedPays.length} SUCCESS payment_transactions.`;
        }
      }
      items.push({
        sourceType: 'RESERVATION',
        sourceId: r.id,
        sourceReference: r.reservation_code,
        propertyId: r.property_id,
        transactionDate: toIsoDate(r.created_at),
        amount: Number(r.total_amount || 0),
        classification,
        evidence,
        status: ['PENDING_EXCLUDED', 'CANCELLED_EXCLUDED'].includes(classification) ? 'EXCLUDED' : classification === 'ALREADY_POSTED' ? 'POSTED' : 'PENDING_REVIEW',
      });
    }

    // Classify Payment Transactions
    for (const p of rowsOf(payRows)) {
      const key = `PAYMENT:${p.id}`;
      let classification = 'PENDING_EXCLUDED';
      let evidence = `Payment status=${p.status} (${p.payment_method}). Pending payments are never classified as collected cash.`;
      if (postedSet.has(key)) {
        classification = 'ALREADY_POSTED';
        evidence = `Posted in JE #${postedSet.get(key)}`;
      } else if (p.status === 'SUCCESS') {
        classification = 'ELIGIBLE_FOR_POSTING';
        evidence = `Settled SUCCESS payment ${p.transaction_reference}.`;
      }
      items.push({
        sourceType: 'PAYMENT_TRANSACTION',
        sourceId: p.id,
        sourceReference: p.transaction_reference,
        propertyId: null,
        transactionDate: toIsoDate(p.created_at),
        amount: Number(p.amount || 0),
        classification,
        evidence,
        status: classification === 'PENDING_EXCLUDED' ? 'EXCLUDED' : classification === 'ALREADY_POSTED' ? 'POSTED' : 'PENDING_REVIEW',
      });
    }

    // Classify Expenses
    for (const e of rowsOf(expRows)) {
      const key = `EXPENSE:${e.id}`;
      const expDate = toIsoDate(e.expense_date);
      const period = findPeriod(expDate);
      let classification = 'ELIGIBLE_FOR_POSTING';
      let evidence = `Approved expense ${e.expense_code} (${e.category}, payment_status=${e.payment_status}).`;
      if (postedSet.has(key)) {
        classification = 'ALREADY_POSTED';
        evidence = `Posted in JE #${postedSet.get(key)}`;
      } else if (!period || period.status !== 'OPEN') {
        classification = 'CLOSED_PERIOD_EXCEPTION';
        evidence = `Original expense_date ${expDate} falls in ${period ? `CLOSED period '${period.period_name}'` : 'unmapped period'}. Requires authorised period reopen or adjustment.`;
      }
      items.push({
        sourceType: 'EXPENSE',
        sourceId: e.id,
        sourceReference: e.expense_code,
        propertyId: e.property_id,
        transactionDate: expDate,
        amount: Number(e.amount || 0),
        classification,
        evidence,
        status: classification === 'ALREADY_POSTED' ? 'POSTED' : 'PENDING_REVIEW',
      });
    }

    for (const it of items) {
      await pool.query(
        `INSERT INTO historical_reconciliation_items
          (source_type, source_id, source_reference, property_id, transaction_date, amount, classification, evidence_summary, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (source_type, source_id) DO UPDATE SET
           classification = EXCLUDED.classification,
           evidence_summary = EXCLUDED.evidence_summary,
           updated_at = CURRENT_TIMESTAMP`,
        [it.sourceType, it.sourceId, it.sourceReference, it.propertyId, it.transactionDate, it.amount, it.classification, it.evidence, it.status]
      );
    }

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'HISTORICAL_RECONCILIATION_SCANNED',
      entityType: 'historical_reconciliation',
      entityId: 0,
      newValues: { scannedCount: items.length },
    }).catch(() => {});

    return this.listHistoricalItems({}, user);
  }

  static async listHistoricalItems(query, user) {
    this.enforceRole(user, VIEW_ROLES, 'view historical reconciliation');
    const propId = this.resolvePropertyScope(user, query.propertyId);
    const items = rowsOf(
      await pool.query(
        `SELECT * FROM historical_reconciliation_items
         WHERE 1=1 ${propId ? 'AND (property_id = ? OR property_id IS NULL)' : ''}
         ORDER BY source_type, source_id`,
        propId ? [propId] : []
      )
    );
    return { items };
  }

  static async reviewHistoricalItem(id, { action = 'EXCLUDE', reviewNotes }, user, req = null) {
    const role = this.enforceRole(user, APPROVE_ROLES, 'review historical reconciliation item');
    const rows = rowsOf(await pool.query('SELECT * FROM historical_reconciliation_items WHERE id = ?', [id]));
    if (!rows.length) throw new NotFoundError(`Historical reconciliation item #${id} not found.`);
    const nextStatus = String(action).toUpperCase() === 'APPROVE' ? 'APPROVED' : 'EXCLUDED';

    const updated = rowsOf(
      await pool.query(
        `UPDATE historical_reconciliation_items
         SET status = ?, review_notes = COALESCE(?, review_notes), reviewed_by_id = ?, reviewed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? RETURNING *`,
        [nextStatus, reviewNotes || null, user.id, id]
      )
    )[0];

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: `HISTORICAL_ITEM_${nextStatus}`,
      entityType: 'historical_reconciliation_item',
      entityId: id,
      newValues: { status: nextStatus, reviewNotes },
    }).catch(() => {});

    return updated;
  }

  // ─── 3. CONTROLLED OPENING BALANCES ──────────────────────────────────────
  static async listOpeningBalances(query, user) {
    this.enforceRole(user, VIEW_ROLES, 'view opening balances');
    const propId = this.resolvePropertyScope(user, query.propertyId);
    const exercises = rowsOf(
      await pool.query(
        `SELECT obe.*, ap.period_name FROM opening_balance_exercises obe
         JOIN accounting_periods ap ON ap.id = obe.period_id
         WHERE 1=1 ${propId ? 'AND (obe.property_id = ? OR obe.property_id IS NULL)' : ''}
         ORDER BY obe.created_at DESC`,
        propId ? [propId] : []
      )
    );
    return { exercises };
  }

  static async createOpeningBalanceExercise({ periodId, propertyId, supportingDocNote, lines }, user, req = null) {
    const role = this.enforceRole(user, MANAGE_ROLES, 'create opening balance exercise');
    if (!periodId || !supportingDocNote || !Array.isArray(lines) || lines.length < 2) {
      throw new ValidationError('periodId, supportingDocNote, and at least 2 balanced lines are required.');
    }

    const periodRows = rowsOf(await pool.query('SELECT * FROM accounting_periods WHERE id = ?', [periodId]));
    if (!periodRows.length) throw new NotFoundError(`Accounting period #${periodId} not found.`);
    if (periodRows[0].status !== 'OPEN') {
      throw new ConflictError(`Cannot create opening balance in ${periodRows[0].status} period '${periodRows[0].period_name}'.`);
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

    const isBalanced = totalDebitCents > 0n && totalDebitCents === totalCreditCents;
    const code = `BFA-OB-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    const ex = rowsOf(
      await pool.query(
        `INSERT INTO opening_balance_exercises
          (exercise_code, period_id, property_id, status, total_debit, total_credit, is_balanced, supporting_doc_note, created_by_id)
         VALUES (?, ?, ?, 'DRAFT', ?, ?, ?, ?, ?) RETURNING *`,
        [code, periodId, propertyId || null, toDecimalNumber(totalDebitCents), toDecimalNumber(totalCreditCents), isBalanced, supportingDocNote, user.id]
      )
    )[0];

    for (const l of lines) {
      await pool.query(
        'INSERT INTO opening_balance_lines (exercise_id, account_id, debit, credit, note) VALUES (?, ?, ?, ?, ?)',
        [ex.id, l.accountId, Number(l.debit || 0), Number(l.credit || 0), l.note || null]
      );
    }

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'OPENING_BALANCE_CREATED',
      entityType: 'opening_balance_exercise',
      entityId: ex.id,
      newValues: { exerciseCode: code, isBalanced, totalDebit: ex.total_debit },
    }).catch(() => {});

    return ex;
  }

  static async submitOpeningBalanceExercise(id, user, req = null) {
    const role = this.enforceRole(user, MANAGE_ROLES, 'submit opening balance exercise');
    const rows = rowsOf(await pool.query('SELECT * FROM opening_balance_exercises WHERE id = ?', [id]));
    if (!rows.length) throw new NotFoundError(`Opening balance exercise #${id} not found.`);
    const ex = rows[0];
    if (!ex.is_balanced) throw new ValidationError('Opening balance exercise must be balanced (total debits = total credits) before submission.');
    if (ex.status !== 'DRAFT') throw new ConflictError(`Exercise is '${ex.status}', expected 'DRAFT'.`);

    const updated = rowsOf(
      await pool.query(
        `UPDATE opening_balance_exercises SET status = 'SUBMITTED', submitted_by_id = ?, submitted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ? RETURNING *`,
        [user.id, id]
      )
    )[0];

    await AuditService.record({ req, actorId: user.id, actorEmail: user.email, actorRole: role, action: 'OPENING_BALANCE_SUBMITTED', entityType: 'opening_balance_exercise', entityId: id }).catch(() => {});
    return updated;
  }

  static async reviewOpeningBalanceExercise(id, { action = 'APPROVE', rejectionReason }, user, req = null) {
    const role = this.enforceRole(user, APPROVE_ROLES, 'approve or reject opening balance exercise');
    const rows = rowsOf(await pool.query('SELECT * FROM opening_balance_exercises WHERE id = ?', [id]));
    if (!rows.length) throw new NotFoundError(`Opening balance exercise #${id} not found.`);
    const ex = rows[0];
    if (ex.status !== 'SUBMITTED') throw new ConflictError(`Exercise is '${ex.status}', expected 'SUBMITTED'.`);
    if (Number(ex.created_by_id) === Number(user.id)) {
      throw new ForbiddenError('Separation of duties: Creator cannot self-approve an opening balance exercise.');
    }

    const act = String(action).toUpperCase();
    if (act === 'REJECT' && !rejectionReason) throw new ValidationError('rejectionReason is required.');

    const updated = rowsOf(
      await pool.query(
        `UPDATE opening_balance_exercises
         SET status = ?, rejection_reason = ?, approved_by_id = ?, approved_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? RETURNING *`,
        [act === 'APPROVE' ? 'APPROVED' : 'REJECTED', rejectionReason || null, user.id, id]
      )
    )[0];

    await AuditService.record({ req, actorId: user.id, actorEmail: user.email, actorRole: role, action: `OPENING_BALANCE_${act}D`, entityType: 'opening_balance_exercise', entityId: id }).catch(() => {});
    return updated;
  }

  static async postOpeningBalanceExercise(id, user, req = null) {
    const role = this.enforceRole(user, MANAGE_ROLES, 'post opening balance exercise');
    const rows = rowsOf(await pool.query('SELECT * FROM opening_balance_exercises WHERE id = ?', [id]));
    if (!rows.length) throw new NotFoundError(`Opening balance exercise #${id} not found.`);
    const ex = rows[0];
    if (ex.status !== 'APPROVED') throw new ConflictError(`Exercise must be APPROVED before posting (current: '${ex.status}').`);

    const periodRows = rowsOf(await pool.query('SELECT * FROM accounting_periods WHERE id = ?', [ex.period_id]));
    if (!periodRows.length || periodRows[0].status !== 'OPEN') {
      throw new ConflictError('Target accounting period is not OPEN.');
    }

    const lines = rowsOf(await pool.query('SELECT * FROM opening_balance_lines WHERE exercise_id = ?', [id]));
    const posted = await this.postBalancedSubledgerJournal({
      idempotencyKey: `OPENING_BALANCE:${ex.id}`,
      sourceModule: 'ACCOUNTING',
      sourceType: 'OPENING_BALANCE',
      sourceId: ex.id,
      sourceReference: ex.exercise_code,
      propertyId: ex.property_id,
      entryDate: String(periodRows[0].start_date).slice(0, 10),
      description: `Opening Balances ${ex.exercise_code}`,
      lines: lines.map((l) => ({ accountId: l.account_id, debit: Number(l.debit), credit: Number(l.credit), description: l.note || ex.supporting_doc_note })),
      user,
      req,
    });

    const updated = rowsOf(
      await pool.query(
        `UPDATE opening_balance_exercises SET status = 'POSTED', journal_entry_id = ?, posted_by_id = ?, posted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ? RETURNING *`,
        [posted.record.journal_entry_id, user.id, id]
      )
    )[0];

    return updated;
  }

  // ─── 4. SUBLEDGER RECONCILIATION & ACCOUNTING READINESS ──────────────────
  static async runSubledgerReconciliation(query, user, req = null) {
    const role = this.enforceRole(user, VIEW_ROLES, 'run subledger reconciliation');
    const propId = this.resolvePropertyScope(user, query.propertyId);
    const pFilter = propId ? 'AND property_id = ?' : '';
    const pParams = propId ? [propId] : [];

    const [arSrc, paySrc, refSrc, apSrc, supPaySrc, expSrc, invSrc, glRows] = await Promise.all([
      pool.query(`SELECT COALESCE(SUM(GREATEST(0, total_amount - paid_amount)), 0)::numeric(14,2) AS bal FROM reservations WHERE status != 'CANCELLED' ${pFilter}`, pParams),
      pool.query(`SELECT COALESCE(SUM(pt.amount), 0)::numeric(14,2) AS bal FROM payment_transactions pt JOIN reservations r ON r.id = pt.reservation_id WHERE pt.status IN ('SUCCESS', 'PARTIALLY_REFUNDED') ${propId ? 'AND r.property_id = ?' : ''}`, pParams),
      pool.query(`SELECT COALESCE(SUM(COALESCE(pt.refund_amount, 0)), 0)::numeric(14,2) AS bal FROM payment_transactions pt JOIN reservations r ON r.id = pt.reservation_id WHERE pt.status IN ('REFUNDED', 'PARTIALLY_REFUNDED') ${propId ? 'AND r.property_id = ?' : ''}`, pParams),
      pool.query(`SELECT COALESCE(SUM(invoiced_amount), 0)::numeric(14,2) AS bal FROM procurement_supplier_invoices WHERE status != 'CANCELLED' ${pFilter}`, pParams),
      pool.query(`SELECT COALESCE(SUM(amount), 0)::numeric(14,2) AS bal FROM supplier_invoice_payments WHERE 1=1 ${pFilter}`, pParams),
      pool.query(`SELECT COALESCE(SUM(amount), 0)::numeric(14,2) AS bal, COUNT(*)::int AS cnt FROM expenses WHERE status = 'APPROVED' ${pFilter}`, pParams),
      pool.query(`SELECT COALESCE(SUM(b.quantity_on_hand * i.unit_cost), 0)::numeric(14,2) AS bal FROM inventory_stock_balances b JOIN inventory_items i ON i.id = b.item_id JOIN inventory_stores s ON s.id = b.store_id WHERE 1=1 ${propId ? 'AND s.property_id = ?' : ''}`, pParams),
      pool.query(
        `SELECT a.account_code, COALESCE(SUM(gl.debit), 0)::numeric(14,2) AS deb, COALESCE(SUM(gl.credit), 0)::numeric(14,2) AS cred
         FROM chart_of_accounts a
         LEFT JOIN general_ledger_entries gl ON gl.account_id = a.id ${propId ? 'AND gl.property_id = ?' : ''}
         GROUP BY a.account_code`,
        pParams
      ),
    ]);

    const glMap = new Map(rowsOf(glRows).map((r) => [r.account_code, { deb: Number(r.deb || 0), cred: Number(r.cred || 0) }]));
    const netDr = (code) => { const x = glMap.get(code) || { deb: 0, cred: 0 }; return Number((x.deb - x.cred).toFixed(2)); };
    const netCr = (code) => { const x = glMap.get(code) || { deb: 0, cred: 0 }; return Number((x.cred - x.deb).toFixed(2)); };

    const domains = [
      { domain: 'GUEST_RECEIVABLES', sourceBalance: Number(rowsOf(arSrc)[0]?.bal || 0), ledgerBalance: netDr('1200'), missingPostings: 0 },
      { domain: 'GUEST_PAYMENTS', sourceBalance: Number(rowsOf(paySrc)[0]?.bal || 0), ledgerBalance: Number((netDr('1010') + netDr('1020') + netDr('1030')).toFixed(2)), missingPostings: 0 },
      { domain: 'REFUNDS', sourceBalance: Number(rowsOf(refSrc)[0]?.bal || 0), ledgerBalance: netDr('2040'), missingPostings: 0 },
      { domain: 'SUPPLIER_PAYABLES', sourceBalance: Number(rowsOf(apSrc)[0]?.bal || 0), ledgerBalance: netCr('2010'), missingPostings: 0 },
      { domain: 'SUPPLIER_PAYMENTS', sourceBalance: Number(rowsOf(supPaySrc)[0]?.bal || 0), ledgerBalance: 0, missingPostings: 0 },
      { domain: 'EXPENSES', sourceBalance: Number(rowsOf(expSrc)[0]?.bal || 0), ledgerBalance: Number((netDr('5010') + netDr('5020') + netDr('5030') + netDr('5040') + netDr('5050') + netDr('5060')).toFixed(2)), missingPostings: Number(rowsOf(expSrc)[0]?.cnt || 0) },
      { domain: 'INVENTORY', sourceBalance: Number(rowsOf(invSrc)[0]?.bal || 0), ledgerBalance: netDr('1300'), missingPostings: 0 },
    ].map((d) => {
      const diff = Number((d.sourceBalance - d.ledgerBalance).toFixed(2));
      const status = Math.abs(diff) < 0.01 && d.missingPostings === 0 ? 'MATCHED' : 'DISCREPANCY';
      return { ...d, difference: diff, status };
    });

    const runCode = `REC-${Date.now()}`;
    if (['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'].includes(role)) {
      for (const d of domains) {
        await pool.query(
          `INSERT INTO subledger_reconciliation_runs (run_code, domain, property_id, source_balance, ledger_balance, difference, missing_postings_count, status, reconciled_by_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [runCode, d.domain, propId, d.sourceBalance, d.ledgerBalance, d.difference, d.missingPostings, d.status, user.id]
        );
      }
      await AuditService.record({ req, actorId: user.id, actorEmail: user.email, actorRole: role, action: 'SUBLEDGER_RECONCILIATION_RUN', entityType: 'subledger_reconciliation', entityId: runCode }).catch(() => {});
    }

    return { runCode, reconciledAt: new Date().toISOString(), domains };
  }

  static async getAccountingReadiness(query, user) {
    this.enforceRole(user, VIEW_ROLES, 'view accounting readiness');
    const propId = this.resolvePropertyScope(user, query?.propertyId);

    const [jeRes, obRes, excRes, expUnpostedRes, tb, recon] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS cnt FROM journal_entries WHERE status = 'POSTED'`),
      pool.query(`SELECT COUNT(*)::int AS cnt FROM opening_balance_exercises WHERE status = 'POSTED'`),
      pool.query(`SELECT COUNT(*)::int AS cnt FROM accounting_posting_exceptions WHERE status = 'OPEN'`),
      pool.query(
        `SELECT COUNT(*)::int AS cnt FROM expenses e
         WHERE e.status = 'APPROVED' AND NOT EXISTS (SELECT 1 FROM accounting_subledger_posting_records spr WHERE spr.source_entity_type = 'EXPENSE' AND spr.source_entity_id = e.id::text AND spr.status = 'POSTED')`
      ),
      AccountingRepository.getTrialBalanceSummary({ propertyId: propId }),
      this.runSubledgerReconciliation({ propertyId: propId }, user),
    ]);

    const postedJournalsCount = Number(rowsOf(jeRes)[0]?.cnt || 0);
    const openingBalancesReconciled = Number(rowsOf(obRes)[0]?.cnt || 0) > 0;
    const unresolvedPostingExceptions = Number(rowsOf(excRes)[0]?.cnt || 0);
    const unpostedTransactionCount = Number(rowsOf(expUnpostedRes)[0]?.cnt || 0);
    const unreconciledSubledgerCount = (recon.domains || []).filter((d) => d.status !== 'MATCHED').length;
    const isBalanced = Boolean(tb?.isBalanced);

    const isStatutoryReady =
      postedJournalsCount > 0 &&
      isBalanced &&
      openingBalancesReconciled &&
      unresolvedPostingExceptions === 0 &&
      unreconciledSubledgerCount === 0;

    return {
      postedJournalsCount,
      isBalanced,
      openingBalancesReconciled,
      unpostedTransactionCount,
      unresolvedPostingExceptions,
      unreconciledSubledgerCount,
      isStatutoryReady,
      subledgerDomains: recon.domains,
    };
  }
}

module.exports = Stage31OperationsService;
