const crypto = require('crypto');
const PDFDocument = require('pdfkit');
const pool = require('../../db/pool');
const AuditService = require('../../core/audit/audit.service');
const AccountingService = require('../accounting/accounting.service');
const {
  ValidationError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
} = require('../../core/errors/apiError');

const FINANCIAL_ROLES = ['ADMIN', 'OWNER', 'MANAGER', 'OPERATIONS_MANAGER'];
const WRITE_ROLES = ['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];
const APPROVAL_ROLES = ['ADMIN', 'OWNER'];

function rowsOf(res) {
  if (!res) return [];
  if (Array.isArray(res)) {
    if (Array.isArray(res[0])) return res[0];
    return res;
  }
  if (Array.isArray(res.rows)) return res.rows;
  return [];
}

function resolveRange({ preset, fromDate, toDate } = {}) {
  const now = new Date();
  const iso = (d) => d.toISOString().slice(0, 10);
  const p = String(preset || '').toLowerCase();
  let start;
  let end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

  if (p === 'today') start = new Date(end);
  else if (p === 'weekly' || p === 'this_week') start = new Date(end.getTime() - 7 * 86400000);
  else if (p === 'monthly' || p === 'this_month') start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  else if (p === 'quarterly' || p === 'this_quarter') start = new Date(Date.UTC(now.getUTCFullYear(), Math.floor(now.getUTCMonth() / 3) * 3, 1));
  else if (p === 'annual' || p === 'this_year') start = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
  else if (fromDate || toDate) {
    start = fromDate ? new Date(`${fromDate}T00:00:00Z`) : new Date(end.getTime() - 30 * 86400000);
    end = toDate ? new Date(`${toDate}T00:00:00Z`) : end;
  } else {
    start = new Date(end.getTime() - 30 * 86400000);
  }

  return {
    fromDate: iso(start),
    toDate: iso(end),
    fromTs: `${iso(start)}T00:00:00.000Z`,
    toTs: `${iso(end)}T23:59:59.999Z`,
  };
}

class Stage30ControlService {
  static enforceRole(user, allowed = FINANCIAL_ROLES, label = 'access financial control') {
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
    if (!user?.propertyId) {
      throw new ForbiddenError('Access denied: User is not assigned to any property.');
    }
    const ownId = parseInt(user.propertyId, 10);
    if (requestedPropertyId && requestedPropertyId !== 'all' && parseInt(requestedPropertyId, 10) !== ownId) {
      throw new ForbiddenError('Access denied: Cannot access financial records outside your assigned property.');
    }
    return ownId;
  }

  // ─── 1. REVENUE CONTROL ──────────────────────────────────────────────────
  static async getRevenueControl(query, user) {
    this.enforceRole(user, FINANCIAL_ROLES, 'view revenue control');
    const propId = this.resolvePropertyScope(user, query.propertyId);
    const range = resolveRange(query);
    const pFilter = propId ? 'AND r.property_id = ?' : '';
    const params = propId ? [range.fromTs, range.toTs, propId] : [range.fromTs, range.toTs];

    const [resSummary, paySummary, extSummary, byMethod, byProperty] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS total_bookings,
                COALESCE(SUM(CASE WHEN r.status != 'CANCELLED' THEN r.total_amount ELSE 0 END), 0)::numeric(14,2) AS gross_booking_value,
                COALESCE(SUM(CASE WHEN r.status IN ('CONFIRMED', 'CHECKED_IN', 'COMPLETED') THEN r.total_amount ELSE 0 END), 0)::numeric(14,2) AS billed_amount,
                COALESCE(SUM(CASE WHEN r.status = 'COMPLETED' THEN r.total_amount ELSE 0 END), 0)::numeric(14,2) AS recognised_completed_revenue,
                COALESCE(SUM(CASE WHEN r.status != 'CANCELLED' THEN r.paid_amount ELSE 0 END), 0)::numeric(14,2) AS paid_against_bookings,
                COALESCE(SUM(CASE WHEN r.status != 'CANCELLED' THEN GREATEST(0, r.total_amount - r.paid_amount) ELSE 0 END), 0)::numeric(14,2) AS outstanding_receivables,
                SUM(CASE WHEN r.status != 'CANCELLED' AND r.paid_amount > 0 AND r.paid_amount < r.total_amount THEN 1 ELSE 0 END)::int AS partial_payment_bookings,
                COALESCE(SUM(CASE WHEN r.status = 'CANCELLED' THEN r.total_amount ELSE 0 END), 0)::numeric(14,2) AS cancelled_booking_value,
                SUM(CASE WHEN r.status = 'CANCELLED' THEN 1 ELSE 0 END)::int AS cancelled_count
         FROM reservations r
         WHERE r.created_at BETWEEN ? AND ? ${pFilter}`,
        params
      ),
      pool.query(
        `SELECT COALESCE(SUM(CASE WHEN pt.status IN ('SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED') AND pt.amount > 0 THEN pt.amount ELSE 0 END), 0)::numeric(14,2) AS gross_collected,
                COALESCE(SUM(CASE WHEN pt.status IN ('SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED') THEN COALESCE(pt.refund_amount, CASE WHEN pt.status = 'REFUNDED' THEN pt.amount ELSE 0 END) ELSE 0 END), 0)::numeric(14,2) AS total_refunds,
                COALESCE(SUM(CASE WHEN pt.status IN ('SUCCESS', 'PARTIALLY_REFUNDED') AND pt.amount > 0 THEN GREATEST(0, pt.amount - COALESCE(pt.refund_amount, 0)) ELSE 0 END), 0)::numeric(14,2) AS net_collected
         FROM payment_transactions pt
         JOIN reservations r ON r.id = pt.reservation_id
         WHERE pt.created_at BETWEEN ? AND ? ${pFilter}`,
        params
      ),
      pool.query(
        `SELECT COUNT(*)::int AS extension_count,
                COALESCE(SUM(CASE WHEN se.status IN ('CONFIRMED', 'GUEST_ACCEPTED', 'PAYMENT_VERIFIED') THEN se.extension_total_amount ELSE 0 END), 0)::numeric(14,2) AS extension_value,
                COALESCE(SUM(CASE WHEN se.payment_status = 'PAYMENT_VERIFIED' THEN se.extension_total_amount ELSE 0 END), 0)::numeric(14,2) AS extension_collected
         FROM stay_extensions se
         WHERE se.created_at BETWEEN ? AND ? ${propId ? 'AND se.property_id = ?' : ''}`,
        params
      ),
      pool.query(
        `SELECT pt.payment_method, COUNT(*)::int AS tx_count,
                COALESCE(SUM(GREATEST(0, pt.amount - COALESCE(pt.refund_amount, 0))), 0)::numeric(14,2) AS net_amount
         FROM payment_transactions pt
         JOIN reservations r ON r.id = pt.reservation_id
         WHERE pt.status IN ('SUCCESS', 'PARTIALLY_REFUNDED') AND pt.created_at BETWEEN ? AND ? ${pFilter}
         GROUP BY pt.payment_method ORDER BY net_amount DESC`,
        params
      ),
      pool.query(
        `SELECT p.id AS property_id, p.name AS property_name,
                COALESCE(SUM(CASE WHEN r.status != 'CANCELLED' THEN r.total_amount ELSE 0 END), 0)::numeric(14,2) AS booking_value,
                COALESCE(SUM(CASE WHEN r.status != 'CANCELLED' THEN r.paid_amount ELSE 0 END), 0)::numeric(14,2) AS collected_amount,
                COALESCE(SUM(CASE WHEN r.status != 'CANCELLED' THEN GREATEST(0, r.total_amount - r.paid_amount) ELSE 0 END), 0)::numeric(14,2) AS outstanding_amount
         FROM properties p
         LEFT JOIN reservations r ON r.property_id = p.id AND r.created_at BETWEEN ? AND ?
         WHERE 1=1 ${propId ? 'AND p.id = ?' : ''}
         GROUP BY p.id, p.name ORDER BY booking_value DESC`,
        params
      ),
    ]);

    return {
      period: { fromDate: range.fromDate, toDate: range.toDate },
      propertyScopeId: propId,
      summary: {
        ...(rowsOf(resSummary)[0] || {}),
        ...(rowsOf(paySummary)[0] || {}),
        extensions: rowsOf(extSummary)[0] || {},
      },
      byPaymentMethod: rowsOf(byMethod),
      byProperty: rowsOf(byProperty),
      accountingBasisNote:
        'Booking value represents non-cancelled reservation totals; net collected reflects completed payment_transactions minus refunds; recognised revenue reflects COMPLETED stays.',
    };
  }

  // ─── 2. PAYMENT RECONCILIATION & DISCREPANCY WORKFLOW ───────────────────
  static async listReconciliations(query, user) {
    this.enforceRole(user, FINANCIAL_ROLES, 'view payment reconciliations');
    const propId = this.resolvePropertyScope(user, query.propertyId);
    const statusFilter = query.status && query.status !== 'ALL' ? String(query.status).toUpperCase() : null;

    const rows = rowsOf(
      await pool.query(
        `SELECT pt.id AS payment_id, pt.transaction_reference, pt.payment_method, pt.amount, pt.refund_amount,
                pt.status AS payment_status, pt.created_at AS payment_date,
                r.id AS reservation_id, r.reservation_code, r.tenant_name, r.property_id, p.name AS property_name, a.unit_number,
                COALESCE(pr.reconciliation_status, 'UNRECONCILED') AS reconciliation_status,
                pr.discrepancy_amount, pr.discrepancy_reason, pr.resolution_notes, pr.reconciled_at, pr.resolved_at,
                (SELECT COUNT(*)::int FROM payment_transactions pt2 WHERE pt2.transaction_reference = pt.transaction_reference AND pt2.transaction_reference IS NOT NULL) AS ref_occurrences
         FROM payment_transactions pt
         JOIN reservations r ON r.id = pt.reservation_id
         JOIN properties p ON p.id = r.property_id
         JOIN apartments a ON a.id = r.apartment_id
         LEFT JOIN payment_reconciliations pr ON pr.payment_id = pt.id
         WHERE 1=1 ${propId ? 'AND r.property_id = ?' : ''}
         ORDER BY pt.created_at DESC LIMIT 100`,
        propId ? [propId] : []
      )
    );

    const filtered = statusFilter ? rows.filter((r) => r.reconciliation_status === statusFilter) : rows;
    return {
      reconciliations: filtered.map((r) => ({
        ...r,
        isDuplicateReference: Number(r.ref_occurrences || 0) > 1,
      })),
    };
  }

  static async reconcilePayment(paymentId, { status = 'MATCHED', matchedAmount, discrepancyReason, providerReference }, user, req = null) {
    const role = this.enforceRole(user, WRITE_ROLES, 'reconcile payments');
    const propId = this.resolvePropertyScope(user, null);

    const pRows = rowsOf(
      await pool.query(
        `SELECT pt.*, r.property_id FROM payment_transactions pt JOIN reservations r ON r.id = pt.reservation_id WHERE pt.id = ?`,
        [paymentId]
      )
    );
    if (!pRows.length) throw new NotFoundError(`Payment #${paymentId} not found.`);
    const pay = pRows[0];
    if (propId && Number(pay.property_id) !== propId) {
      throw new ForbiddenError('Access denied: Payment belongs to another property.');
    }

    const nextStatus = String(status).toUpperCase();
    if (!['MATCHED', 'DISCREPANCY'].includes(nextStatus)) {
      throw new ValidationError('Reconciliation status must be MATCHED or DISCREPANCY.');
    }
    if (nextStatus === 'DISCREPANCY' && (!discrepancyReason || String(discrepancyReason).trim().length < 5)) {
      throw new ValidationError('A documented discrepancyReason is required when flagging a discrepancy.');
    }

    const expected = Number(pay.amount || 0);
    const matched = matchedAmount !== undefined ? Number(matchedAmount) : expected;
    const discAmt = Number((expected - matched).toFixed(2));

    const rec = rowsOf(
      await pool.query(
        `INSERT INTO payment_reconciliations
          (payment_id, reconciliation_status, provider_reference, expected_amount, matched_amount, discrepancy_amount, discrepancy_reason, reconciled_by_id, reconciled_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT (payment_id) DO UPDATE SET
           reconciliation_status = EXCLUDED.reconciliation_status,
           provider_reference = COALESCE(EXCLUDED.provider_reference, payment_reconciliations.provider_reference),
           matched_amount = EXCLUDED.matched_amount,
           discrepancy_amount = EXCLUDED.discrepancy_amount,
           discrepancy_reason = EXCLUDED.discrepancy_reason,
           reconciled_by_id = EXCLUDED.reconciled_by_id,
           reconciled_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
         RETURNING *`,
        [paymentId, nextStatus, providerReference || pay.transaction_reference || null, expected, matched, discAmt, discrepancyReason || null, user.id]
      )
    )[0];

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'PAYMENT_RECONCILED',
      entityType: 'payment_reconciliation',
      entityId: rec.id,
      newValues: { paymentId, status: nextStatus, discrepancyAmount: discAmt },
    }).catch(() => {});

    return rec;
  }

  static async resolveDiscrepancy(paymentId, { resolutionNotes }, user, req = null) {
    const role = this.enforceRole(user, WRITE_ROLES, 'resolve payment discrepancies');
    if (!resolutionNotes || String(resolutionNotes).trim().length < 5) {
      throw new ValidationError('resolutionNotes (at least 5 characters) are required.');
    }
    const propId = this.resolvePropertyScope(user, null);
    const pRows = rowsOf(
      await pool.query(
        `SELECT pr.*, r.property_id
         FROM payment_reconciliations pr
         JOIN payment_transactions pt ON pt.id = pr.payment_id
         JOIN reservations r ON r.id = pt.reservation_id
         WHERE pr.payment_id = ?`,
        [paymentId]
      )
    );
    if (!pRows.length) throw new NotFoundError(`Reconciliation record for payment #${paymentId} not found.`);
    if (propId && Number(pRows[0].property_id) !== propId) {
      throw new ForbiddenError('Access denied: Payment belongs to another property.');
    }

    const updated = rowsOf(
      await pool.query(
        `UPDATE payment_reconciliations
         SET reconciliation_status = 'RESOLVED', resolution_notes = ?, resolved_by_id = ?, resolved_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
         WHERE payment_id = ? RETURNING *`,
        [String(resolutionNotes).trim(), user.id, paymentId]
      )
    )[0];

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'PAYMENT_DISCREPANCY_RESOLVED',
      entityType: 'payment_reconciliation',
      entityId: updated.id,
      newValues: { paymentId, resolutionNotes },
    }).catch(() => {});

    return updated;
  }

  // ─── 3. ACCOUNTS RECEIVABLE & AGEING ─────────────────────────────────────
  static async getReceivablesAgeing(query, user) {
    this.enforceRole(user, FINANCIAL_ROLES, 'view accounts receivable');
    const propId = this.resolvePropertyScope(user, query.propertyId);

    const rows = rowsOf(
      await pool.query(
        `SELECT r.id AS reservation_id, r.reservation_code, r.tenant_name, r.tenant_email,
                r.property_id, p.name AS property_name, a.unit_number,
                r.check_in_date, r.check_out_date, r.status,
                r.total_amount, r.paid_amount,
                GREATEST(0, r.total_amount - r.paid_amount)::numeric(14,2) AS outstanding_balance,
                GREATEST(0, (CURRENT_DATE - r.check_out_date))::int AS days_past_checkout
         FROM reservations r
         JOIN properties p ON p.id = r.property_id
         JOIN apartments a ON a.id = r.apartment_id
         WHERE r.status != 'CANCELLED' AND r.total_amount > r.paid_amount ${propId ? 'AND r.property_id = ?' : ''}
         ORDER BY days_past_checkout DESC, outstanding_balance DESC LIMIT 150`,
        propId ? [propId] : []
      )
    );

    const buckets = { current: 0, days_1_30: 0, days_31_60: 0, days_61_90: 0, days_90_plus: 0 };
    const items = rows.map((r) => {
      const bal = Number(r.outstanding_balance || 0);
      const days = Number(r.days_past_checkout || 0);
      let bucket = 'current';
      if (days >= 91) bucket = 'days_90_plus';
      else if (days >= 61) bucket = 'days_61_90';
      else if (days >= 31) bucket = 'days_31_60';
      else if (days >= 1) bucket = 'days_1_30';
      buckets[bucket] = Number((buckets[bucket] + bal).toFixed(2));
      return { ...r, ageingBucket: bucket };
    });

    const totalReceivable = Number(Object.values(buckets).reduce((a, b) => a + b, 0).toFixed(2));
    return { propertyScopeId: propId, totalReceivable, ageingBuckets: buckets, receivables: items };
  }

  // ─── 4. ACCOUNTS PAYABLE & SUPPLIER STATEMENTS ───────────────────────────
  static async listPayables(query, user) {
    this.enforceRole(user, FINANCIAL_ROLES, 'view accounts payable');
    const propId = this.resolvePropertyScope(user, query.propertyId);

    const invoices = rowsOf(
      await pool.query(
        `SELECT si.id, si.invoice_number, si.supplier_id, s.name AS supplier_name,
                si.property_id, p.name AS property_name, si.purchase_order_id, po.po_code,
                si.goods_receipt_id, gr.grn_code,
                si.invoiced_amount, si.due_date, si.status, si.expense_id, si.created_at,
                COALESCE((SELECT SUM(sip.amount) FROM supplier_invoice_payments sip WHERE sip.invoice_id = si.id), 0)::numeric(14,2) AS amount_paid
         FROM procurement_supplier_invoices si
         JOIN suppliers s ON s.id = si.supplier_id
         JOIN properties p ON p.id = si.property_id
         LEFT JOIN purchase_orders po ON po.id = si.purchase_order_id
         LEFT JOIN goods_receipts gr ON gr.id = si.goods_receipt_id
         WHERE si.status != 'CANCELLED' ${propId ? 'AND si.property_id = ?' : ''}
         ORDER BY si.created_at DESC LIMIT 150`,
        propId ? [propId] : []
      )
    ).map((inv) => {
      const total = Number(inv.invoiced_amount || 0);
      const paid = Number(inv.amount_paid || 0);
      const outstanding = Math.max(0, Number((total - paid).toFixed(2)));
      const isOverdue = Boolean(inv.due_date && outstanding > 0 && new Date(inv.due_date) < new Date());
      return { ...inv, amount_paid: paid, outstanding_payable: outstanding, isOverdue };
    });

    const totalPayable = Number(invoices.reduce((a, i) => a + i.outstanding_payable, 0).toFixed(2));
    const overduePayable = Number(invoices.filter((i) => i.isOverdue).reduce((a, i) => a + i.outstanding_payable, 0).toFixed(2));
    return { propertyScopeId: propId, totalPayable, overduePayable, invoices };
  }

  static async recordInvoicePayment(invoiceId, { amount, paymentMethod = 'BANK_TRANSFER', paymentReference, notes }, user, req = null) {
    const role = this.enforceRole(user, WRITE_ROLES, 'record supplier invoice payment');
    const propId = this.resolvePropertyScope(user, null);
    const amt = Number(amount);
    if (!amt || amt <= 0) throw new ValidationError('Payment amount must be greater than 0.');
    if (!paymentReference || String(paymentReference).trim().length < 3) {
      throw new ValidationError('A unique paymentReference is required.');
    }

    const cleanRef = String(paymentReference).trim();
    const conn = typeof pool.getConnection === 'function' ? await pool.getConnection() : null;
    const run = async (sql, params = []) => (conn ? (await conn.query(sql, params))[0] : rowsOf(await pool.query(sql, params)));

    let payment;
    try {
      if (conn) await conn.beginTransaction();

      const invRows = await run(
        `SELECT si.*, COALESCE((SELECT SUM(sip.amount) FROM supplier_invoice_payments sip WHERE sip.invoice_id = si.id), 0) AS paid_so_far
         FROM procurement_supplier_invoices si WHERE si.id = ? ${conn ? 'FOR UPDATE' : ''}`,
        [invoiceId]
      );
      if (!invRows.length) throw new NotFoundError(`Supplier invoice #${invoiceId} not found.`);
      const inv = invRows[0];
      if (propId && Number(inv.property_id) !== propId) {
        throw new ForbiddenError('Access denied: Invoice belongs to another property.');
      }

      const remaining = Number((Number(inv.invoiced_amount) - Number(inv.paid_so_far || 0)).toFixed(2));
      if (amt > remaining) {
        throw new ValidationError(`Payment amount (${amt}) exceeds remaining payable (${remaining}).`);
      }

      const dupRef = await run('SELECT id FROM supplier_invoice_payments WHERE payment_reference = ?', [cleanRef]);
      if (dupRef.length) throw new ConflictError(`Duplicate paymentReference '${paymentReference}'.`);

      const insRows = await run(
        `INSERT INTO supplier_invoice_payments (invoice_id, supplier_id, property_id, amount, payment_method, payment_reference, recorded_by_id, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        [invoiceId, inv.supplier_id, inv.property_id, amt, String(paymentMethod).toUpperCase(), cleanRef, user.id, notes || null]
      );
      payment = insRows[0];

      const newPaid = Number(inv.paid_so_far || 0) + amt;
      if (newPaid >= Number(inv.invoiced_amount)) {
        await run(`UPDATE procurement_supplier_invoices SET status = 'PAID', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [invoiceId]);
      }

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
      action: 'SUPPLIER_INVOICE_PAID',
      entityType: 'supplier_invoice_payment',
      entityId: payment.id,
      newValues: { invoiceId, amount: amt, paymentReference: cleanRef },
    }).catch(() => {});

    return payment;
  }

  // ─── 5. CASH FLOW & PROPERTY P&L ─────────────────────────────────────────
  static async getCashFlowStatement(query, user) {
    this.enforceRole(user, FINANCIAL_ROLES, 'view cash flow statement');
    const propId = this.resolvePropertyScope(user, query.propertyId);
    const range = resolveRange(query);
    const pFilter = propId ? 'AND property_id = ?' : '';

    const [inflowRes, expOutRes, supOutRes, arRes, apRes] = await Promise.all([
      pool.query(
        `SELECT COALESCE(SUM(GREATEST(0, pt.amount - COALESCE(pt.refund_amount, 0))), 0)::numeric(14,2) AS cash_inflows
         FROM payment_transactions pt JOIN reservations r ON r.id = pt.reservation_id
         WHERE pt.status IN ('SUCCESS', 'PARTIALLY_REFUNDED') AND pt.created_at BETWEEN ? AND ? ${propId ? 'AND r.property_id = ?' : ''}`,
        propId ? [range.fromTs, range.toTs, propId] : [range.fromTs, range.toTs]
      ),
      pool.query(
        `SELECT COALESCE(SUM(amount), 0)::numeric(14,2) AS paid_expenses_outflow
         FROM expenses
         WHERE status = 'APPROVED' AND payment_status = 'PAID'
           AND NOT EXISTS (SELECT 1 FROM procurement_supplier_invoices si WHERE si.expense_id = expenses.id)
           AND expense_date BETWEEN ? AND ? ${pFilter}`,
        propId ? [range.fromDate, range.toDate, propId] : [range.fromDate, range.toDate]
      ),
      pool.query(
        `SELECT COALESCE(SUM(amount), 0)::numeric(14,2) AS supplier_payments_outflow
         FROM supplier_invoice_payments WHERE paid_at BETWEEN ? AND ? ${pFilter}`,
        propId ? [range.fromTs, range.toTs, propId] : [range.fromTs, range.toTs]
      ),
      this.getReceivablesAgeing({ propertyId: propId }, user),
      this.listPayables({ propertyId: propId }, user),
    ]);

    const inflows = Number(rowsOf(inflowRes)[0]?.cash_inflows || 0);
    const expOut = Number(rowsOf(expOutRes)[0]?.paid_expenses_outflow || 0);
    const supOut = Number(rowsOf(supOutRes)[0]?.supplier_payments_outflow || 0);
    const outflows = Number((expOut + supOut).toFixed(2));

    return {
      period: { fromDate: range.fromDate, toDate: range.toDate },
      propertyScopeId: propId,
      actualCashInflows: inflows,
      actualCashOutflows: outflows,
      outflowBreakdown: { paidExpenses: expOut, supplierInvoicePayments: supOut },
      netCashMovement: Number((inflows - outflows).toFixed(2)),
      nonCashWorkingCapital: {
        outstandingReceivables: arRes.totalReceivable,
        outstandingPayables: apRes.totalPayable,
      },
      methodologyNote: 'Cash flow reflects actual settled receipts and actual paid disbursements only. Invoice-linked expenses are excluded from paidExpenses so supplier_invoice_payments are never double-counted.',
    };
  }

  static async getPropertyPnL(query, user) {
    this.enforceRole(user, FINANCIAL_ROLES, 'view property P&L');
    const propId = this.resolvePropertyScope(user, query.propertyId);
    const range = resolveRange(query);

    const props = rowsOf(await pool.query(`SELECT id, name, code FROM properties WHERE 1=1 ${propId ? 'AND id = ?' : ''} ORDER BY name`, propId ? [propId] : []));
    const propIds = props.map((p) => p.id);
    if (!propIds.length) return { period: { fromDate: range.fromDate, toDate: range.toDate }, properties: [] };

    const [revRes, expRes, invRes, unitRes] = await Promise.all([
      pool.query(
        `SELECT r.property_id,
                COALESCE(SUM(CASE WHEN r.status = 'COMPLETED' THEN r.total_amount ELSE 0 END), 0)::numeric(14,2) AS recognised_revenue,
                COALESCE(SUM(CASE WHEN r.status = 'COMPLETED' THEN GREATEST(1, (r.check_out_date - r.check_in_date)) ELSE 0 END), 0)::int AS occupied_nights
         FROM reservations r WHERE r.property_id = ANY(?) AND r.created_at BETWEEN ? AND ? GROUP BY r.property_id`,
        [propIds, range.fromTs, range.toTs]
      ),
      pool.query(
        `SELECT property_id, category, COALESCE(SUM(amount), 0)::numeric(14,2) AS amount
         FROM expenses
         WHERE property_id = ANY(?) AND status = 'APPROVED'
           AND NOT EXISTS (SELECT 1 FROM procurement_supplier_invoices si WHERE si.expense_id = expenses.id)
           AND category NOT IN ('INVENTORY', 'PROCUREMENT_STOCK')
           AND expense_date BETWEEN ? AND ?
         GROUP BY property_id, category`,
        [propIds, range.fromDate, range.toDate]
      ),
      pool.query(
        `SELECT s.property_id, COALESCE(SUM(ABS(m.quantity_delta) * m.unit_cost), 0)::numeric(14,2) AS consumption_cost
         FROM inventory_ledger_movements m JOIN inventory_stores s ON s.id = m.store_id
         WHERE s.property_id = ANY(?) AND m.movement_type IN ('HOUSEKEEPING_CONSUMPTION', 'MAINTENANCE_CONSUMPTION') AND m.created_at BETWEEN ? AND ?
         GROUP BY s.property_id`,
        [propIds, range.fromTs, range.toTs]
      ),
      pool.query(
        `SELECT property_id, COUNT(*)::int AS total_units FROM apartments WHERE is_active = TRUE AND property_id = ANY(?) GROUP BY property_id`,
        [propIds]
      ),
    ]);

    const revMap = new Map(rowsOf(revRes).map((r) => [Number(r.property_id), r]));
    const invMap = new Map(rowsOf(invRes).map((r) => [Number(r.property_id), Number(r.consumption_cost || 0)]));
    const unitMap = new Map(rowsOf(unitRes).map((r) => [Number(r.property_id), Number(r.total_units || 0)]));
    const expRows = rowsOf(expRes);

    const properties = props.map((p) => {
      const rv = revMap.get(Number(p.id)) || {};
      const recRev = Number(rv.recognised_revenue || 0);
      const occNights = Number(rv.occupied_nights || 0);
      const pExps = expRows.filter((e) => Number(e.property_id) === Number(p.id));
      const byCat = {};
      let totalOpEx = 0;
      for (const e of pExps) {
        const amt = Number(e.amount || 0);
        byCat[e.category] = amt;
        totalOpEx += amt;
      }
      const invCost = invMap.get(Number(p.id)) || 0;
      const totalCosts = Number((totalOpEx + invCost).toFixed(2));
      const grossOperatingResult = Number((recRev - totalCosts).toFixed(2));
      return {
        propertyId: p.id,
        propertyName: p.name,
        totalUnits: unitMap.get(Number(p.id)) || 0,
        recognisedRevenue: recRev,
        operatingExpenses: Number(totalOpEx.toFixed(2)),
        inventoryConsumptionCost: invCost,
        expenseByCategory: byCat,
        grossOperatingResult,
        occupiedNights: occNights,
        costPerOccupiedNight: occNights > 0 ? Number((totalCosts / occNights).toFixed(2)) : null,
      };
    });

    return {
      period: { fromDate: range.fromDate, toDate: range.toDate },
      includedCostCategories: ['APPROVED_DIRECT_OPERATING_EXPENSES', 'INVENTORY_CONSUMPTION_COST'],
      excludedCostCategories: [
        'UNAPPROVED_EXPENSES',
        'OPEN_PURCHASE_ORDERS',
        'INVOICE_LINKED_AND_INVENTORY_PURCHASE_EXPENSES_EXCLUDED_TO_PREVENT_DOUBLE_COUNTING',
        'DEPRECIATION_TAX_FINANCING',
      ],
      properties,
    };
  }

  // ─── 6. BUDGETING & FINANCIAL CONTROLS ───────────────────────────────────
  static async listBudgets(query, user) {
    this.enforceRole(user, FINANCIAL_ROLES, 'view financial budgets');
    const propId = this.resolvePropertyScope(user, query.propertyId);

    const budgets = rowsOf(
      await pool.query(
        `SELECT b.*, p.name AS property_name,
                COALESCE((
                  SELECT SUM(e.amount) FROM expenses e
                  WHERE e.status = 'APPROVED' AND e.category = b.category
                    AND (b.property_id IS NULL OR e.property_id = b.property_id)
                    AND EXTRACT(YEAR FROM e.expense_date) = b.fiscal_year
                ), 0)::numeric(14,2) AS actual_spent
         FROM financial_budgets b
         LEFT JOIN properties p ON p.id = b.property_id
         WHERE 1=1 ${propId ? 'AND b.property_id = ?' : ''}
         ORDER BY b.fiscal_year DESC, b.created_at DESC`,
        propId ? [propId] : []
      )
    ).map((b) => {
      const alloc = Number(b.allocated_amount || 0);
      const actual = Number(b.actual_spent || 0);
      const util = alloc > 0 ? Number(((actual / alloc) * 100).toFixed(1)) : null;
      return {
        ...b,
        actual_spent: actual,
        variance: Number((alloc - actual).toFixed(2)),
        utilisationPct: util,
        isExceeded: actual > alloc,
      };
    });

    return { budgets };
  }

  static async createBudget(data, user, req = null) {
    const role = this.enforceRole(user, WRITE_ROLES, 'create financial budget');
    const propId = data.propertyId ? this.resolvePropertyScope(user, data.propertyId) : this.resolvePropertyScope(user, null);
    if (!data.periodType || !data.fiscalYear || !data.category || data.allocatedAmount === undefined) {
      throw new ValidationError('periodType, fiscalYear, category, and allocatedAmount are required.');
    }

    const code = `BFA-BUD-${data.fiscalYear}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const created = rowsOf(
      await pool.query(
        `INSERT INTO financial_budgets (budget_code, property_id, period_type, fiscal_year, period_number, category, allocated_amount, status, notes, created_by_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?) RETURNING *`,
        [code, propId, String(data.periodType).toUpperCase(), parseInt(data.fiscalYear, 10), parseInt(data.periodNumber, 10) || 1, String(data.category).toUpperCase(), Number(data.allocatedAmount), data.notes || null, user.id]
      )
    )[0];

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'FINANCIAL_BUDGET_CREATED',
      entityType: 'financial_budget',
      entityId: created.id,
      newValues: { budgetCode: code, allocatedAmount: created.allocated_amount },
    }).catch(() => {});

    return created;
  }

  static async reviewBudget(budgetId, { action, rejectionReason }, user, req = null) {
    const role = this.enforceRole(user, APPROVAL_ROLES, 'approve or reject budgets');
    const rows = rowsOf(await pool.query('SELECT * FROM financial_budgets WHERE id = ?', [budgetId]));
    if (!rows.length) throw new NotFoundError(`Budget #${budgetId} not found.`);
    const budget = rows[0];

    // Separation of duties: creator cannot self-approve
    if (Number(budget.created_by_id) === Number(user.id)) {
      throw new ForbiddenError('Separation of duties: You cannot approve or reject a budget you created.');
    }
    const act = String(action || 'APPROVE').toUpperCase();
    if (!['APPROVE', 'REJECT'].includes(act)) throw new ValidationError('action must be APPROVE or REJECT.');
    if (act === 'REJECT' && !rejectionReason) throw new ValidationError('rejectionReason is required.');

    const updated = rowsOf(
      await pool.query(
        `UPDATE financial_budgets
         SET status = ?, rejection_reason = ?, approved_by_id = ?, approved_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? RETURNING *`,
        [act === 'APPROVE' ? 'APPROVED' : 'REJECTED', rejectionReason || null, user.id, budgetId]
      )
    )[0];

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: `FINANCIAL_BUDGET_${act}D`,
      entityType: 'financial_budget',
      entityId: budgetId,
      newValues: { status: updated.status },
    }).catch(() => {});

    return updated;
  }

  static async reviseBudget(budgetId, { newAmount, reason }, user, req = null) {
    const role = this.enforceRole(user, ['ADMIN'], 'revise approved budget');
    if (!reason || String(reason).trim().length < 5) throw new ValidationError('Revision reason is required.');
    const rows = rowsOf(await pool.query('SELECT * FROM financial_budgets WHERE id = ?', [budgetId]));
    if (!rows.length) throw new NotFoundError(`Budget #${budgetId} not found.`);
    const prev = rows[0];

    await pool.query(
      'INSERT INTO financial_budget_revisions (budget_id, previous_amount, new_amount, reason, changed_by_id) VALUES (?, ?, ?, ?, ?)',
      [budgetId, prev.allocated_amount, Number(newAmount), String(reason).trim(), user.id]
    );

    const updated = rowsOf(
      await pool.query('UPDATE financial_budgets SET allocated_amount = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? RETURNING *', [Number(newAmount), budgetId])
    )[0];

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'FINANCIAL_BUDGET_REVISED',
      entityType: 'financial_budget',
      entityId: budgetId,
      newValues: { previousAmount: prev.allocated_amount, newAmount: Number(newAmount), reason },
    }).catch(() => {});

    return updated;
  }

  // ─── 7. UNIFIED 15-REPORT FINANCIAL REPORTING CENTRE ─────────────────────
  static async generateFinancialReport(query, user) {
    const role = this.enforceRole(user, FINANCIAL_ROLES, 'generate financial reports');
    const propId = this.resolvePropertyScope(user, query.propertyId);
    const range = resolveRange(query);
    const type = String(query.reportType || 'monthly_management').toLowerCase();

    let data;
    let dataSource = 'BFA PostgreSQL Authoritative Financial Tables';
    let exclusions = 'Unapproved drafts and voided records are excluded.';

    if (type === 'trial_balance') {
      data = await AccountingService.getTrialBalanceSummary(query, user);
    } else if (type === 'general_ledger') {
      data = await AccountingService.listLedger(query, user);
    } else if (type === 'balance_sheet') {
      data = await AccountingService.getBalanceSheet(query, user);
      exclusions = 'Reflects posted double-entry journal balances only; verify opening balance reconciliation before statutory use.';
    } else if (type === 'profit_and_loss' || type === 'property_pnl') {
      data = await this.getPropertyPnL(query, user);
    } else if (type === 'cash_flow') {
      data = await this.getCashFlowStatement(query, user);
    } else if (type === 'accounts_receivable') {
      data = await this.getReceivablesAgeing(query, user);
    } else if (type === 'accounts_payable' || type === 'supplier_statement') {
      data = await this.listPayables(query, user);
    } else if (type === 'payment_reconciliation') {
      data = await this.listReconciliations(query, user);
    } else if (type === 'budget_vs_actual') {
      data = await this.listBudgets(query, user);
    } else if (type === 'revenue_report') {
      data = await this.getRevenueControl(query, user);
    } else if (type === 'outstanding_commitments') {
      const poRows = rowsOf(
        await pool.query(
          `SELECT po_code, property_id, status, total_amount, created_at FROM purchase_orders
           WHERE status IN ('APPROVED', 'SENT_TO_SUPPLIER', 'PARTIALLY_RECEIVED') ${propId ? 'AND property_id = ?' : ''}`,
          propId ? [propId] : []
        )
      );
      data = { openPurchaseOrders: poRows };
    } else if (type === 'expense_report') {
      const expRows = rowsOf(
        await pool.query(
          `SELECT category, status, payment_status, COUNT(*)::int AS count, COALESCE(SUM(amount), 0)::numeric(14,2) AS total
           FROM expenses WHERE expense_date BETWEEN ? AND ? AND status != 'VOIDED' ${propId ? 'AND property_id = ?' : ''}
           GROUP BY category, status, payment_status`,
          propId ? [range.fromDate, range.toDate, propId] : [range.fromDate, range.toDate]
        )
      );
      data = { expenses: expRows };
    } else if (type === 'tax_summary') {
      const Stage32 = require('../accounting/stage32CloseCompliance.service');
      data = await Stage32.getTaxSummaryReport(query, user);
    } else if (type === 'period_end_adjustments') {
      data = {
        adjustments: rowsOf(
          await pool.query(
            `SELECT id, journal_number, accounting_period_id AS period_id, entry_date, source_type AS reference, description, total_debit, status, created_at
             FROM journal_entries WHERE source_type LIKE 'ADJUSTMENT%' ORDER BY created_at DESC LIMIT 100`
          )
        ),
      };
    } else {
      // monthly_management
      const [rev, cf, ar, ap] = await Promise.all([
        this.getRevenueControl(query, user),
        this.getCashFlowStatement(query, user),
        this.getReceivablesAgeing(query, user),
        this.listPayables(query, user),
      ]);
      data = { revenue: rev.summary, cashFlow: cf, receivablesTotal: ar.totalReceivable, payablesTotal: ap.totalPayable };
    }

    const Stage31OperationsService = require('../accounting/stage31Operations.service');
    let readiness;
    try {
      readiness = await Stage31OperationsService.getAccountingReadiness(query, user);
    } catch {
      const postedRows = rowsOf(await pool.query(`SELECT COUNT(*)::int AS posted_count FROM journal_entries WHERE status = 'POSTED'`));
      const postedCount = Number(postedRows[0]?.posted_count || 0);
      readiness = {
        postedJournalsCount: postedCount,
        isBalanced: data?.isBalanced !== undefined ? Boolean(data.isBalanced) : true,
        openingBalancesReconciled: false,
        unpostedTransactionCount: 0,
        unresolvedPostingExceptions: 0,
        unreconciledSubledgerCount: 0,
        isStatutoryReady: false,
      };
    }

    if (readiness.postedJournalsCount === 0) {
      exclusions = `${exclusions} LIMITATION: Zero posted double-entry journal entries exist yet; general ledger statements are incomplete and not statutory-ready.`;
    } else if (!readiness.isStatutoryReady) {
      exclusions = `${exclusions} LIMITATION: Ledger has ${readiness.unreconciledSubledgerCount} unreconciled subledger(s), ${readiness.unresolvedPostingExceptions} exception(s), or unposted opening balances.`;
    }

    return {
      metadata: {
        reportType: type,
        period: { fromDate: range.fromDate, toDate: range.toDate },
        scope: propId ? `Property #${propId}` : 'All Authorized Properties',
        currency: 'NGN',
        dataSource,
        exclusions,
        postedJournalsCount: readiness.postedJournalsCount,
        isBalanced: readiness.isBalanced,
        openingBalancesReconciled: readiness.openingBalancesReconciled,
        unpostedTransactionCount: readiness.unpostedTransactionCount,
        unresolvedPostingExceptions: readiness.unresolvedPostingExceptions,
        unreconciledSubledgerCount: readiness.unreconciledSubledgerCount,
        isStatutoryReady: readiness.isStatutoryReady,
        generatedByRole: role,
        generatedAt: new Date().toISOString(),
      },
      data,
    };
  }

  static async exportFinancialReport(query, user, req = null) {
    const role = this.enforceRole(user, FINANCIAL_ROLES, 'export financial reports');
    const fmt = String(query.format || 'csv').toLowerCase();
    if (!['csv', 'pdf'].includes(fmt)) throw new ValidationError('format must be csv or pdf.');

    const report = await this.generateFinancialReport(query, user);

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'STAGE30_FINANCIAL_REPORT_EXPORTED',
      entityType: 'financial_report',
      entityId: report.metadata.reportType,
      newValues: { format: fmt, scope: report.metadata.scope },
    }).catch(() => {});

    if (fmt === 'csv') {
      const safe = (v) => {
        const s = String(v ?? '');
        const clean = /^[=+\-@]/.test(s) ? `'${s}` : s;
        return `"${clean.replace(/"/g, '""')}"`;
      };
      const lines = [
        `"Report",${safe(report.metadata.reportType)}`,
        `"Period",${safe(`${report.metadata.period.fromDate} to ${report.metadata.period.toDate}`)}`,
        `"Currency",${safe(report.metadata.currency)}`,
        `"Scope",${safe(report.metadata.scope)}`,
        `"Generated At",${safe(report.metadata.generatedAt)}`,
        '',
        '"Metric","Value"',
      ];
      const walk = (obj, p = '') => {
        for (const [k, v] of Object.entries(obj || {})) {
          if (v !== null && typeof v === 'object' && !Array.isArray(v)) walk(v, `${p}${k}.`);
          else if (Array.isArray(v)) lines.push(`${safe(`${p}${k}`)},${safe(JSON.stringify(v))}`);
          else lines.push(`${safe(`${p}${k}`)},${safe(v)}`);
        }
      };
      walk(report.data);
      const { buildDownloadFilename } = require('../../core/utils/downloadFilename');
      const finTitles = {
        'financial-overview': 'Financial_Overview',
        overview: 'Financial_Overview',
        'income-statement': 'Income_Statement',
        'balance-sheet': 'Balance_Sheet',
        'cash-flow': 'Cash_Flow_Statement',
        'revenue-control': 'Revenue_Control_Report',
        reconciliation: 'Financial_Reconciliation_Report',
        receivables: 'Accounts_Receivable_Report',
        payables: 'Accounts_Payable_Report',
        'budget-variance': 'Budget_Variance_Report',
        'tax-summary': 'Tax_Compliance_Summary',
        'trial-balance': 'Trial_Balance_Report',
        'general-ledger': 'General_Ledger_Export',
      };
      const rType = String(report.metadata.reportType || 'financial').toLowerCase();
      const filename = buildDownloadFilename({
        title: finTitles[rType] || `Financial_${rType}_Report`,
        startDate: report.metadata.period?.fromDate,
        endDate: report.metadata.period?.toDate,
        extension: 'csv',
      });
      return { contentType: 'text/csv', filename, buffer: Buffer.from(lines.join('\r\n'), 'utf8') };
    }

    const pdfBuf = await new Promise((resolve, reject) => {
      const doc = new PDFDocument({ margin: 45, size: 'A4' });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
      doc.fontSize(16).text('BFA APARTMENTS — FINANCIAL CONTROL REPORT');
      doc.fontSize(11).text(`Report: ${report.metadata.reportType.toUpperCase()} (${report.metadata.currency})`);
      doc.fontSize(9.5).text(`Period: ${report.metadata.period.fromDate} to ${report.metadata.period.toDate} | Scope: ${report.metadata.scope}`);
      doc.text(`Source: ${report.metadata.dataSource}`);
      doc.text(`Exclusions: ${report.metadata.exclusions}`);
      doc.moveDown(1);
      doc.fontSize(8.5).text(JSON.stringify(report.data, null, 2));
      doc.end();
    });
    const { buildDownloadFilename } = require('../../core/utils/downloadFilename');
    const finTitles = {
      'financial-overview': 'Financial_Overview',
      overview: 'Financial_Overview',
      'income-statement': 'Income_Statement',
      'balance-sheet': 'Balance_Sheet',
      'cash-flow': 'Cash_Flow_Statement',
      'revenue-control': 'Revenue_Control_Report',
      reconciliation: 'Financial_Reconciliation_Report',
      receivables: 'Accounts_Receivable_Report',
      payables: 'Accounts_Payable_Report',
      'budget-variance': 'Budget_Variance_Report',
      'tax-summary': 'Tax_Compliance_Summary',
      'trial-balance': 'Trial_Balance_Report',
      'general-ledger': 'General_Ledger_Export',
    };
    const rType = String(report.metadata.reportType || 'financial').toLowerCase();
    const filename = buildDownloadFilename({
      title: finTitles[rType] || `Financial_${rType}_Report`,
      startDate: report.metadata.period?.fromDate,
      endDate: report.metadata.period?.toDate,
      extension: 'pdf',
    });
    return { contentType: 'application/pdf', filename, buffer: pdfBuf };
  }
}

module.exports = Stage30ControlService;
