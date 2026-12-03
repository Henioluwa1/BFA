const pool = require('../../db/pool');
const { ForbiddenError, NotFoundError } = require('../../core/errors/apiError');

const PERSONAL_ONLY_ROLES = ['STAFF', 'RECEPTIONIST', 'AGENT'];
const MANAGEMENT_FINANCE_ROLES = ['OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];

function rowsOf(res) {
  if (!res) return [];
  if (Array.isArray(res)) {
    if (Array.isArray(res[0])) return res[0];
    return res;
  }
  if (Array.isArray(res.rows)) return res.rows;
  return [];
}

function roundMoney(n) {
  return Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
}

class FinancialAttributionService {
  static isPersonalOnlyRole(role) {
    return PERSONAL_ONLY_ROLES.includes(String(role || '').toUpperCase());
  }

  static isManagementFinanceRole(role) {
    return MANAGEMENT_FINANCE_ROLES.includes(String(role || '').toUpperCase());
  }

  static assertNotSuperAdmin(user, label = 'access financial data') {
    const role = String(user?.role || '').toUpperCase();
    if (role === 'SUPER_ADMIN') {
      throw new ForbiddenError(`Access denied: SUPER_ADMIN is excluded from all financial information (${label}).`);
    }
    return role;
  }

  /**
   * Single authoritative reservation attribution predicate.
   * Uses existing attribution fields without double-crediting across staff:
   * - For AGENT users (user.agent_id != null): r.agent_id = user.agent_id
   *   OR (r.agent_id IS NULL AND COALESCE(r.assigned_staff_id, r.created_by, r.accepted_by_user_id) = user.id)
   * - For internal staff/receptionist/manager/admin:
   *   COALESCE(r.assigned_staff_id, r.created_by, r.accepted_by_user_id) = user.id
   * If a booking is transferred/reassigned via assigned_staff_id, only the current assignee is credited.
   */
  static buildAttributionWhere(targetUser, alias = 'r') {
    const userId = Number(targetUser.id);
    const agentId = targetUser.agent_id != null ? Number(targetUser.agent_id) : (targetUser.agentId != null ? Number(targetUser.agentId) : null);

    if (agentId && String(targetUser.role || '').toUpperCase() === 'AGENT') {
      return {
        sql: `(${alias}.agent_id = ? OR (${alias}.agent_id IS NULL AND COALESCE(${alias}.assigned_staff_id, ${alias}.created_by, ${alias}.accepted_by_user_id) = ?))`,
        params: [agentId, userId],
      };
    }

    return {
      sql: `COALESCE(${alias}.assigned_staff_id, ${alias}.created_by, ${alias}.accepted_by_user_id) = ?`,
      params: [userId],
    };
  }

  /**
   * List staff/agents eligible for the Manager+ Financial Overview staff filter,
   * strictly scoped to the manager's authorized property.
   */
  static async getStaffOptions(requestingUser, { propertyId } = {}) {
    const role = this.assertNotSuperAdmin(requestingUser, 'list financial staff options');
    if (!this.isManagementFinanceRole(role)) {
      throw new ForbiddenError('Access denied: Only authorised managers and executives can list staff financial filters.');
    }

    let scopedPropertyId = propertyId && propertyId !== 'all' ? Number(propertyId) : null;
    if (['MANAGER', 'OPERATIONS_MANAGER'].includes(role)) {
      if (!requestingUser.propertyId) {
        throw new ForbiddenError('Access denied: Manager is not assigned to any property.');
      }
      if (scopedPropertyId && scopedPropertyId !== Number(requestingUser.propertyId)) {
        throw new ForbiddenError('Access denied: You are not authorized for this property.');
      }
      scopedPropertyId = Number(requestingUser.propertyId);
    }

    let sql = `
      SELECT
        u.id AS user_id,
        u.name,
        u.email,
        u.role,
        COALESCE(u.property_id, e.property_id) AS property_id,
        u.agent_id,
        e.id AS employee_id,
        e.job_title
      FROM users u
      LEFT JOIN employees e ON e.user_id = u.id
      WHERE u.status = 'ACTIVE'
        AND UPPER(u.role) <> 'SUPER_ADMIN'
        AND UPPER(u.role) IN ('STAFF', 'RECEPTIONIST', 'AGENT', 'MANAGER', 'OPERATIONS_MANAGER', 'ADMIN')
    `;
    const params = [];
    if (scopedPropertyId) {
      sql += ` AND (u.property_id = ? OR e.property_id = ?)`;
      params.push(scopedPropertyId, scopedPropertyId);
    }
    sql += ` ORDER BY u.name ASC`;

    const rows = rowsOf(await pool.query(sql, params));
    return rows.map((r) => ({
      userId: Number(r.user_id),
      name: r.name,
      email: r.email,
      role: String(r.role || '').toUpperCase(),
      propertyId: r.property_id != null ? Number(r.property_id) : null,
      agentId: r.agent_id != null ? Number(r.agent_id) : null,
      employeeId: r.employee_id != null ? Number(r.employee_id) : null,
      jobTitle: r.job_title || r.role,
    }));
  }

  /**
   * Resolve and authorize a target staff user for Manager+ filtering.
   */
  static async resolveAuthorizedTargetUser(requestingUser, targetUserId, requestedPropertyId = null) {
    const role = this.assertNotSuperAdmin(requestingUser, 'view staff financial contribution');
    const cleanId = Number(targetUserId);
    if (!Number.isFinite(cleanId) || cleanId <= 0) {
      throw new NotFoundError('Target staff user not found.');
    }

    const userRows = rowsOf(
      await pool.query(
        `SELECT u.id, u.name, u.email, u.role, COALESCE(u.property_id, e.property_id) AS property_id, u.agent_id, e.id AS employee_id, e.job_title
         FROM users u
         LEFT JOIN employees e ON e.user_id = u.id
         WHERE u.id = ? LIMIT 1`,
        [cleanId]
      )
    );
    if (!userRows.length) {
      throw new NotFoundError(`Staff user #${cleanId} not found.`);
    }
    const target = userRows[0];
    if (String(target.role || '').toUpperCase() === 'SUPER_ADMIN') {
      throw new ForbiddenError('SUPER_ADMIN has no financial attribution.');
    }

    if (['MANAGER', 'OPERATIONS_MANAGER'].includes(role)) {
      if (!requestingUser.propertyId) {
        throw new ForbiddenError('Access denied: Manager is not assigned to any property.');
      }
      if (target.property_id != null && Number(target.property_id) !== Number(requestingUser.propertyId)) {
        throw new ForbiddenError('Access denied: Target employee is outside your authorized property scope.');
      }
      if (requestedPropertyId && requestedPropertyId !== 'all' && Number(requestedPropertyId) !== Number(requestingUser.propertyId)) {
        throw new ForbiddenError('Access denied: Property outside your authorized scope.');
      }
    }

    return target;
  }

  /**
   * Compute attributable financial metrics for a single user over [fromDate, toDate].
   */
  static async getUserContribution({ targetUser, propertyId = null, fromDate = null, toDate = null }) {
    const attr = this.buildAttributionWhere(targetUser, 'r');
    const propId = propertyId && propertyId !== 'all' ? Number(propertyId) : null;

    // 1. Payments (Actual collections, refunds, pending — excluding failed & child rows)
    let paySql = `
      SELECT
        COALESCE(SUM(CASE WHEN pt.parent_transaction_id IS NULL AND pt.amount > 0 AND pt.status IN ('SUCCESS', 'COMPLETED', 'PARTIALLY_REFUNDED', 'REFUNDED') THEN pt.amount ELSE 0 END), 0) AS gross_collected,
        COALESCE(SUM(CASE WHEN pt.parent_transaction_id IS NULL THEN COALESCE(pt.refund_amount, 0) ELSE 0 END), 0) AS total_refunded,
        COALESCE(SUM(CASE WHEN pt.parent_transaction_id IS NULL AND pt.amount > 0 AND pt.status = 'PENDING' THEN pt.amount ELSE 0 END), 0) AS pending_payments,
        COUNT(CASE WHEN pt.parent_transaction_id IS NULL AND pt.amount > 0 AND pt.status IN ('SUCCESS', 'COMPLETED', 'PARTIALLY_REFUNDED', 'REFUNDED') THEN 1 END)::int AS successful_payment_count
      FROM payment_transactions pt
      JOIN reservations r ON r.id = pt.reservation_id
      WHERE ${attr.sql}
    `;
    const payParams = [...attr.params];
    if (propId) {
      paySql += ' AND r.property_id = ?';
      payParams.push(propId);
    }
    if (fromDate) {
      paySql += ' AND DATE(COALESCE(pt.paid_at, pt.created_at)) >= ?';
      payParams.push(fromDate);
    }
    if (toDate) {
      paySql += ' AND DATE(COALESCE(pt.paid_at, pt.created_at)) <= ?';
      payParams.push(toDate);
    }

    // 2. Reservations (Booked value, paid, outstanding, successful, completed stays, cancelled)
    let resSql = `
      SELECT
        COUNT(r.id)::int AS total_bookings,
        COUNT(CASE WHEN r.status IN ('CONFIRMED', 'CHECKED_IN', 'CHECKED_OUT', 'COMPLETED') THEN 1 END)::int AS successful_bookings,
        COUNT(CASE WHEN r.status IN ('CHECKED_OUT', 'COMPLETED') THEN 1 END)::int AS completed_stays,
        COUNT(CASE WHEN r.status = 'CANCELLED' THEN 1 END)::int AS cancelled_bookings,
        COALESCE(SUM(CASE WHEN r.status NOT IN ('CANCELLED') THEN r.total_amount ELSE 0 END), 0) AS booked_value,
        COALESCE(SUM(CASE WHEN r.status NOT IN ('CANCELLED') THEN r.paid_amount ELSE 0 END), 0) AS paid_on_bookings,
        COALESCE(SUM(CASE WHEN r.status = 'CANCELLED' THEN r.total_amount ELSE 0 END), 0) AS cancelled_value
      FROM reservations r
      WHERE ${attr.sql}
    `;
    const resParams = [...attr.params];
    if (propId) {
      resSql += ' AND r.property_id = ?';
      resParams.push(propId);
    }
    if (fromDate) {
      resSql += ' AND r.check_in_date >= ?';
      resParams.push(fromDate);
    }
    if (toDate) {
      resSql += ' AND r.check_in_date <= ?';
      resParams.push(toDate);
    }

    // 3. Trend series (monthly or daily when range <= 31 days)
    const isShortRange =
      Boolean(fromDate && toDate) &&
      Math.ceil((new Date(toDate) - new Date(fromDate)) / 86400000) <= 31;

    const payBucketExpr = isShortRange
      ? `TO_CHAR(DATE(COALESCE(pt.paid_at, pt.created_at)), 'YYYY-MM-DD')`
      : `TO_CHAR(DATE(COALESCE(pt.paid_at, pt.created_at)), 'YYYY-MM')`;
    const resBucketExpr = isShortRange
      ? `TO_CHAR(r.check_in_date, 'YYYY-MM-DD')`
      : `TO_CHAR(r.check_in_date, 'YYYY-MM')`;

    let mPaySql = `
      SELECT
        ${payBucketExpr} AS bucket,
        COALESCE(SUM(CASE WHEN pt.parent_transaction_id IS NULL AND pt.amount > 0 AND pt.status IN ('SUCCESS', 'COMPLETED', 'PARTIALLY_REFUNDED', 'REFUNDED') THEN pt.amount ELSE 0 END), 0) AS gross_collected,
        COALESCE(SUM(CASE WHEN pt.parent_transaction_id IS NULL THEN COALESCE(pt.refund_amount, 0) ELSE 0 END), 0) AS total_refunded
      FROM payment_transactions pt
      JOIN reservations r ON r.id = pt.reservation_id
      WHERE ${attr.sql}
    `;
    const mPayParams = [...attr.params];
    if (propId) { mPaySql += ' AND r.property_id = ?'; mPayParams.push(propId); }
    if (fromDate) { mPaySql += ' AND DATE(COALESCE(pt.paid_at, pt.created_at)) >= ?'; mPayParams.push(fromDate); }
    if (toDate) { mPaySql += ' AND DATE(COALESCE(pt.paid_at, pt.created_at)) <= ?'; mPayParams.push(toDate); }
    mPaySql += ` GROUP BY ${payBucketExpr} ORDER BY bucket ASC`;

    let mResSql = `
      SELECT
        ${resBucketExpr} AS bucket,
        COALESCE(SUM(CASE WHEN r.status NOT IN ('CANCELLED') THEN r.total_amount ELSE 0 END), 0) AS booked_value
      FROM reservations r
      WHERE ${attr.sql}
    `;
    const mResParams = [...attr.params];
    if (propId) { mResSql += ' AND r.property_id = ?'; mResParams.push(propId); }
    if (fromDate) { mResSql += ' AND r.check_in_date >= ?'; mResParams.push(fromDate); }
    if (toDate) { mResSql += ' AND r.check_in_date <= ?'; mResParams.push(toDate); }
    mResSql += ` GROUP BY ${resBucketExpr} ORDER BY bucket ASC`;

    // 4. Attributable bookings list
    let listSql = `
      SELECT
        r.id,
        r.reservation_code,
        r.property_id,
        p.name AS property_name,
        r.tenant_name,
        r.check_in_date,
        r.check_out_date,
        r.status,
        r.payment_status,
        r.total_amount,
        r.paid_amount
      FROM reservations r
      LEFT JOIN properties p ON p.id = r.property_id
      WHERE ${attr.sql}
    `;
    const listParams = [...attr.params];
    if (propId) { listSql += ' AND r.property_id = ?'; listParams.push(propId); }
    if (fromDate) { listSql += ' AND r.check_in_date >= ?'; listParams.push(fromDate); }
    if (toDate) { listSql += ' AND r.check_in_date <= ?'; listParams.push(toDate); }
    listSql += ' ORDER BY r.check_in_date DESC, r.id DESC LIMIT 50';

    const [payRows, resRows, mPayRows, mResRows, listRows] = await Promise.all([
      pool.query(paySql, payParams).then(rowsOf),
      pool.query(resSql, resParams).then(rowsOf),
      pool.query(mPaySql, mPayParams).then(rowsOf),
      pool.query(mResSql, mResParams).then(rowsOf),
      pool.query(listSql, listParams).then(rowsOf),
    ]);

    const p = payRows[0] || {};
    const r = resRows[0] || {};

    const grossCollected = roundMoney(p.gross_collected);
    const totalRefunded = roundMoney(p.total_refunded);
    const netCollections = Math.max(0, roundMoney(grossCollected - totalRefunded));
    const pendingPayments = roundMoney(p.pending_payments);

    const bookedValue = roundMoney(r.booked_value);
    const paidOnBookings = roundMoney(r.paid_on_bookings);
    const outstandingValue = Math.max(0, roundMoney(bookedValue - paidOnBookings));
    const cancelledBookingValue = roundMoney(r.cancelled_value);

    const totalBookingsCount = Number(r.total_bookings || 0);
    const successfulBookingsCount = Number(r.successful_bookings || 0);
    const completedStaysCount = Number(r.completed_stays || 0);
    const cancelledBookingsCount = Number(r.cancelled_bookings || 0);

    const conversionCompletionRatePct =
      totalBookingsCount > 0 ? Math.round((successfulBookingsCount / totalBookingsCount) * 1000) / 10 : 0;
    const refundImpactPct =
      grossCollected > 0 ? Math.round((totalRefunded / grossCollected) * 1000) / 10 : 0;

    const bucketSet = new Set();
    mPayRows.forEach((x) => x.bucket && bucketSet.add(x.bucket));
    mResRows.forEach((x) => x.bucket && bucketSet.add(x.bucket));
    const payMap = new Map(mPayRows.map((x) => [x.bucket, x]));
    const resMap = new Map(mResRows.map((x) => [x.bucket, x]));

    const monthlyTrends = Array.from(bucketSet)
      .sort()
      .map((bucket) => {
        const mp = payMap.get(bucket) || {};
        const mr = resMap.get(bucket) || {};
        const g = roundMoney(mp.gross_collected);
        const ref = roundMoney(mp.total_refunded);
        const net = Math.max(0, roundMoney(g - ref));
        const b = roundMoney(mr.booked_value);
        return {
          period: bucket,
          month: bucket,
          bookedRevenue: b,
          grossCollected: g,
          refunds: ref,
          netCollections: net,
          collections: net,
          netRevenue: net,
        };
      });

    const attributableBookings = listRows.map((row) => {
      const total = roundMoney(row.total_amount);
      const paid = roundMoney(row.paid_amount);
      const isCancelled = String(row.status || '').toUpperCase() === 'CANCELLED';
      return {
        id: Number(row.id),
        reservationCode: row.reservation_code,
        propertyId: Number(row.property_id),
        propertyName: row.property_name || `Property #${row.property_id}`,
        tenantName: row.tenant_name,
        checkInDate: row.check_in_date,
        checkOutDate: row.check_out_date,
        status: row.status,
        paymentStatus: row.payment_status,
        totalAmount: total,
        paidAmount: paid,
        outstandingAmount: isCancelled ? 0 : Math.max(0, roundMoney(total - paid)),
      };
    });

    return {
      period: { fromDate: fromDate || null, toDate: toDate || null },
      kpis: {
        grossCollected,
        totalRefunded,
        netRevenue: netCollections,
        netCollections,
        bookedRevenue: bookedValue,
        bookedValue,
        outstandingReceivables: outstandingValue,
        outstandingValue,
        pendingPayments,
        successfulBookingsCount,
        completedStaysCount,
        cancelledBookingsCount,
        cancelledBookingValue,
        totalBookingsCount,
        successfulPaymentCount: Number(p.successful_payment_count || 0),
        conversionCompletionRatePct,
        refundImpactPct,
      },
      monthlyTrends,
      attributableBookings,
    };
  }

  /**
   * Summarize historical unattributed reservations for Manager+ transparency.
   */
  static async getUnattributedSummary({ propertyId = null, fromDate = null, toDate = null } = {}) {
    let sql = `
      SELECT
        COUNT(r.id)::int AS count,
        COALESCE(SUM(CASE WHEN r.status NOT IN ('CANCELLED') THEN r.total_amount ELSE 0 END), 0) AS booked_value,
        COALESCE(SUM(CASE WHEN r.status NOT IN ('CANCELLED') THEN r.paid_amount ELSE 0 END), 0) AS paid_value
      FROM reservations r
      WHERE r.assigned_staff_id IS NULL
        AND r.created_by IS NULL
        AND r.accepted_by_user_id IS NULL
        AND r.agent_id IS NULL
    `;
    const params = [];
    if (propertyId && propertyId !== 'all') {
      sql += ' AND r.property_id = ?';
      params.push(Number(propertyId));
    }
    if (fromDate) {
      sql += ' AND r.check_in_date >= ?';
      params.push(fromDate);
    }
    if (toDate) {
      sql += ' AND r.check_in_date <= ?';
      params.push(toDate);
    }
    const row = rowsOf(await pool.query(sql, params))[0] || {};
    return {
      unattributedBookingsCount: Number(row.count || 0),
      unattributedBookedValue: roundMoney(row.booked_value),
      unattributedPaidValue: roundMoney(row.paid_value),
    };
  }
}

module.exports = FinancialAttributionService;
