const PDFDocument = require('pdfkit');
const pool = require('../../db/pool');
const AuditService = require('../../core/audit/audit.service');
const { ForbiddenError, ValidationError } = require('../../core/errors/apiError');

const MANAGEMENT_ROLES = ['SUPER_ADMIN', 'ADMIN', 'OWNER', 'MANAGER', 'OPERATIONS_MANAGER'];
const FINANCIAL_MANAGEMENT_ROLES = ['ADMIN', 'OWNER', 'OPERATIONS_MANAGER'];
const FRONT_OFFICE_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER', 'RECEPTIONIST'];
// Managers have portfolio-wide property access for onboarding and property
// performance management. Financial visibility remains controlled separately
// by FINANCIAL_MANAGEMENT_ROLES.
const GLOBAL_ROLES = ['SUPER_ADMIN', 'ADMIN', 'OWNER', 'MANAGER'];

function extractRows(res) {
  if (!res) return [];
  if (Array.isArray(res)) {
    if (Array.isArray(res[0])) return res[0];
    return res;
  }
  if (Array.isArray(res.rows)) return res.rows;
  return [];
}

function resolveDateRange({ preset, fromDate, toDate } = {}) {
  const now = new Date();
  const toIso = (d) => d.toISOString().slice(0, 10);
  const p = String(preset || '').toLowerCase();

  let start;
  let end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

  if (p === 'today') {
    start = new Date(end);
  } else if (p === 'yesterday') {
    end = new Date(end.getTime() - 86400000);
    start = new Date(end);
  } else if (p === 'this_week') {
    const day = end.getUTCDay();
    start = new Date(end.getTime() - day * 86400000);
  } else if (p === 'last_week') {
    const day = end.getUTCDay();
    end = new Date(end.getTime() - (day + 1) * 86400000);
    start = new Date(end.getTime() - 6 * 86400000);
  } else if (p === 'this_month') {
    start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  } else if (p === 'last_month') {
    start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
  } else if (p === 'this_quarter') {
    const qMonth = Math.floor(now.getUTCMonth() / 3) * 3;
    start = new Date(Date.UTC(now.getUTCFullYear(), qMonth, 1));
  } else if (p === 'this_year') {
    start = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
  } else if (['1d', '1w', '1m', '3m', '6m', '1y'].includes(p)) {
    const units = { '1d': 1, '1w': 7, '1m': 30, '3m': 90, '6m': 180, '1y': 365 };
    start = new Date(end.getTime() - (units[p] - 1) * 86400000);
  } else if (fromDate || toDate) {
    start = fromDate ? new Date(`${fromDate}T00:00:00Z`) : new Date(end.getTime() - 30 * 86400000);
    end = toDate ? new Date(`${toDate}T00:00:00Z`) : end;
  } else {
    start = new Date(end.getTime() - 30 * 86400000);
  }

  return {
    fromDate: toIso(start),
    toDate: toIso(end),
    fromTs: `${toIso(start)}T00:00:00.000Z`,
    toTs: `${toIso(end)}T23:59:59.999Z`,
  };
}

class OperationsAnalyticsService {
  static enforceRole(user, allowedRoles, label = 'access this analytics resource') {
    const role = String(user?.role || '').toUpperCase();
    if (!allowedRoles.includes(role)) {
      throw new ForbiddenError(`Access denied: Role '${role}' is not authorized to ${label}.`);
    }
    return role;
  }

  static resolveAuthorizedPropertyId(user, requestedPropertyId) {
    const role = String(user?.role || '').toUpperCase();
    if (GLOBAL_ROLES.includes(role)) {
      if (requestedPropertyId && requestedPropertyId !== 'all') {
        const pid = parseInt(requestedPropertyId, 10);
        if (!Number.isInteger(pid) || pid < 1) throw new ValidationError('Invalid propertyId.');
        return pid;
      }
      return null;
    }

    // A newly provisioned MANAGER may not have a primary property yet. The
    // Property Performance page is portfolio-oriented, so that manager may
    // inspect the authorized property portfolio until an explicit assignment
    // is made. Assigned managers remain strictly property-scoped below.
    if (role === 'MANAGER' && !user?.propertyId) return null;

    if (!user?.propertyId) {
      throw new ForbiddenError('Access denied: User is not assigned to any property.');
    }
    const userPropId = parseInt(user.propertyId, 10);
    if (requestedPropertyId && requestedPropertyId !== 'all' && parseInt(requestedPropertyId, 10) !== userPropId) {
      throw new ForbiddenError('Access denied: You cannot access analytics for a property outside your assigned scope.');
    }
    return userPropId;
  }

  static async getExecutiveDashboard(query, user) {
    const role = this.enforceRole(user, MANAGEMENT_ROLES, 'view the management executive dashboard');
    const isSuperAdmin = role === 'SUPER_ADMIN';
    const hasFinancialAccess = FINANCIAL_MANAGEMENT_ROLES.includes(role);
    const propId = this.resolveAuthorizedPropertyId(user, query.propertyId);
    const range = resolveDateRange(query);

    const pFilter = propId ? 'AND property_id = ?' : '';
    const pParams = propId ? [propId] : [];
    const rangeParams = propId ? [range.fromTs, range.toTs, propId] : [range.fromTs, range.toTs];
    const dateRangeParams = propId ? [range.fromDate, range.toDate, propId] : [range.fromDate, range.toDate];

    const [
      propRes,
      aptRes,
      resRes,
      payRes,
      expRes,
      poRes,
      maintRes,
      hkRes,
      alertsRes,
    ] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total_properties FROM properties WHERE 1=1 ${propId ? 'AND id = ?' : ''}`, pParams),
      pool.query(
        `SELECT COUNT(*)::int AS total_apartments,
                SUM(CASE WHEN status = 'OCCUPIED' THEN 1 ELSE 0 END)::int AS occupied,
                SUM(CASE WHEN status IN ('AVAILABLE', 'READY') THEN 1 ELSE 0 END)::int AS available,
                SUM(CASE WHEN status = 'MAINTENANCE' OR maintenance_status != 'OPERATIONAL' THEN 1 ELSE 0 END)::int AS under_maintenance,
                SUM(CASE WHEN status = 'DIRTY' OR housekeeping_status = 'DIRTY' THEN 1 ELSE 0 END)::int AS awaiting_cleaning,
                SUM(CASE WHEN housekeeping_status = 'CLEANED' THEN 1 ELSE 0 END)::int AS awaiting_inspection
         FROM apartments WHERE is_active = TRUE ${pFilter}`,
        pParams
      ),
      pool.query(
        `SELECT COUNT(*)::int AS reservation_volume,
                SUM(CASE WHEN status IN ('CHECKED_IN', 'COMPLETED') THEN 1 ELSE 0 END)::int AS check_in_volume,
                SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END)::int AS check_out_volume${hasFinancialAccess ? `,
                COALESCE(SUM(CASE WHEN status != 'CANCELLED' THEN GREATEST(0, total_amount - paid_amount) ELSE 0 END), 0)::numeric(12,2) AS outstanding_balances` : ''}
         FROM reservations
         WHERE created_at BETWEEN ? AND ? ${pFilter}`,
        rangeParams
      ),
      !hasFinancialAccess
        ? Promise.resolve([])
        : pool.query(
            `SELECT COALESCE(SUM(CASE WHEN pt.status IN ('SUCCESS', 'PARTIALLY_REFUNDED') AND pt.amount > 0 THEN GREATEST(0, pt.amount - COALESCE(pt.refund_amount, 0)) ELSE 0 END), 0)::numeric(12,2) AS actual_revenue_collected,
                    COALESCE(SUM(CASE WHEN pt.status = 'PENDING' THEN pt.amount ELSE 0 END), 0)::numeric(12,2) AS pending_payments
             FROM payment_transactions pt
             JOIN reservations r ON r.id = pt.reservation_id
             WHERE pt.created_at BETWEEN ? AND ? ${propId ? 'AND r.property_id = ?' : ''}`,
            rangeParams
          ),
      !hasFinancialAccess
        ? Promise.resolve([])
        : pool.query(
            `SELECT COALESCE(SUM(CASE WHEN status = 'APPROVED' THEN amount ELSE 0 END), 0)::numeric(12,2) AS approved_expenses,
                    COALESCE(SUM(CASE WHEN status IN ('DRAFT', 'RECORDED') THEN amount ELSE 0 END), 0)::numeric(12,2) AS unapproved_expenses
             FROM expenses
             WHERE expense_date BETWEEN ? AND ? AND status != 'VOIDED' ${pFilter}`,
            dateRangeParams
          ),
      !hasFinancialAccess
        ? Promise.resolve([])
        : pool.query(
            `SELECT COALESCE(SUM(CASE WHEN status IN ('APPROVED', 'SENT_TO_SUPPLIER', 'PARTIALLY_RECEIVED') THEN total_amount ELSE 0 END), 0)::numeric(12,2) AS open_commitments
             FROM purchase_orders
             WHERE created_at BETWEEN ? AND ? ${pFilter}`,
            rangeParams
          ),
      pool.query(
        `SELECT SUM(CASE WHEN status IN ('OPEN', 'IN_PROGRESS') THEN 1 ELSE 0 END)::int AS open_work_orders,
                COUNT(*)::int AS total_work_orders
         FROM maintenance_requests
         WHERE 1=1 ${pFilter}`,
        pParams
      ),
      pool.query(
        `SELECT ROUND(AVG(EXTRACT(EPOCH FROM (completed_at - checkout_at)) / 60.0) FILTER (WHERE completed_at IS NOT NULL AND checkout_at IS NOT NULL), 1) AS avg_turnaround_mins,
                SUM(CASE WHEN status NOT IN ('COMPLETED', 'CANCELLED') THEN 1 ELSE 0 END)::int AS active_hk_tasks
         FROM housekeeping_tasks
         WHERE created_at BETWEEN ? AND ? ${pFilter}`,
        rangeParams
      ),
      pool.query(
        `SELECT COUNT(*)::int AS active_inventory_alerts
         FROM inventory_alerts a JOIN inventory_stores s ON s.id = a.store_id
         WHERE a.status = 'ACTIVE' ${propId ? 'AND s.property_id = ?' : ''}`,
        pParams
      ),
    ]);

    const apt = extractRows(aptRes)[0] || {};
    const totalApts = Number(apt.total_apartments || 0);
    const occupied = Number(apt.occupied || 0);
    const occupancyRatePct = totalApts > 0 ? Number(((occupied / totalApts) * 100).toFixed(1)) : 0;

    return {
      period: { fromDate: range.fromDate, toDate: range.toDate },
      propertyScopeId: propId,
      propertiesCount: extractRows(propRes)[0]?.total_properties || 0,
      apartments: {
        total: totalApts,
        occupied,
        available: Number(apt.available || 0),
        underMaintenance: Number(apt.under_maintenance || 0),
        awaitingCleaning: Number(apt.awaiting_cleaning || 0),
        awaitingInspection: Number(apt.awaiting_inspection || 0),
        occupancyRatePct,
      },
      reservations: extractRows(resRes)[0] || {},
      ...(hasFinancialAccess
        ? {
            financials: {
              ...(extractRows(payRes)[0] || {}),
              ...(extractRows(expRes)[0] || {}),
              ...(extractRows(poRes)[0] || {}),
              note: 'Actual revenue reflects completed payment_transactions; procurement commitments reflect open approved POs separately from approved expenses.',
            },
          }
        : {}),
      operations: {
        ...(extractRows(maintRes)[0] || {}),
        ...(extractRows(hkRes)[0] || {}),
        activeInventoryAlerts: extractRows(alertsRes)[0]?.active_inventory_alerts || 0,
      },
    };
  }

  static async getPropertyComparison(query, user) {
    const role = this.enforceRole(user, MANAGEMENT_ROLES, 'view property performance comparison');
    const hasFinancialAccess = FINANCIAL_MANAGEMENT_ROLES.includes(role);
    const propId = this.resolveAuthorizedPropertyId(user, query.propertyId);
    const range = resolveDateRange(query);

    const propsRes = await pool.query(
      `SELECT id, name, code, property_type,
              (SELECT COUNT(*) FROM event_spaces es WHERE es.property_id = properties.id AND es.status <> 'INACTIVE')::int AS event_space_count
       FROM properties WHERE 1=1 ${propId ? 'AND id = ?' : ''} ORDER BY name ASC`,
      propId ? [propId] : []
    );
    const props = extractRows(propsRes);
    if (props.length === 0) return { period: range, properties: [] };

    const propIds = props.map((p) => p.id);
    const [aptRows, resRows, payRows, expRows, hkRows, maintRows, invRows] = await Promise.all([
      pool.query(
        `SELECT property_id, COUNT(*)::int AS total_units,
                SUM(CASE WHEN status = 'OCCUPIED' THEN 1 ELSE 0 END)::int AS occupied_units,
                SUM(CASE WHEN status IN ('AVAILABLE', 'READY') AND housekeeping_status = 'INSPECTED_READY' AND maintenance_status = 'OPERATIONAL' THEN 1 ELSE 0 END)::int AS ready_units,
                SUM(CASE WHEN status = 'MAINTENANCE' THEN 1 ELSE 0 END)::int AS maintenance_units
         FROM apartments WHERE is_active = TRUE AND property_id = ANY(?) GROUP BY property_id`,
        [propIds]
      ),
      pool.query(
        `SELECT property_id, COUNT(*)::int AS reservation_count,
                SUM(CASE WHEN status IN ('CONFIRMED', 'CHECKED_IN') THEN 1 ELSE 0 END)::int AS confirmed_reservations,
                SUM(CASE WHEN status IN ('CHECKED_IN', 'COMPLETED') THEN 1 ELSE 0 END)::int AS checkins,
                SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END)::int AS checkouts,
                SUM(CASE WHEN status = 'CANCELLED' THEN 1 ELSE 0 END)::int AS cancelled_reservations,
                COUNT(DISTINCT CASE WHEN status IN ('CONFIRMED', 'CHECKED_IN', 'COMPLETED') AND check_in_date < ? AND check_out_date > ? THEN apartment_id END)::int AS period_occupied_units,
                ROUND(AVG(EXTRACT(EPOCH FROM (check_out_date::timestamp - check_in_date::timestamp)) / 86400.0) FILTER (WHERE status != 'CANCELLED'), 1) AS avg_stay_nights
         FROM reservations WHERE property_id = ANY(?) AND created_at BETWEEN ? AND ? GROUP BY property_id`,
        [range.toTs, range.fromTs, propIds, range.fromTs, range.toTs]
      ),
      !hasFinancialAccess
        ? Promise.resolve([])
        : pool.query(
            `SELECT r.property_id,
                    COALESCE(SUM(GREATEST(0, pt.amount - COALESCE(pt.refund_amount, 0))), 0)::numeric(12,2) AS revenue
             FROM payment_transactions pt JOIN reservations r ON r.id = pt.reservation_id
             WHERE r.property_id = ANY(?) AND pt.status IN ('SUCCESS', 'PARTIALLY_REFUNDED') AND pt.amount > 0 AND pt.created_at BETWEEN ? AND ?
             GROUP BY r.property_id`,
            [propIds, range.fromTs, range.toTs]
          ),
      !hasFinancialAccess
        ? Promise.resolve([])
        : pool.query(
            `SELECT property_id, COALESCE(SUM(amount), 0)::numeric(12,2) AS expenses
             FROM expenses WHERE property_id = ANY(?) AND status != 'VOIDED' AND expense_date BETWEEN ? AND ? GROUP BY property_id`,
            [propIds, range.fromDate, range.toDate]
          ),
      pool.query(
        `SELECT property_id, COUNT(*)::int AS hk_tasks,
                SUM(CASE WHEN reclean_count > 0 THEN 1 ELSE 0 END)::int AS failed_or_reclean,
                ROUND(AVG(EXTRACT(EPOCH FROM (completed_at - checkout_at)) / 60.0) FILTER (WHERE completed_at IS NOT NULL AND checkout_at IS NOT NULL), 1) AS avg_turnaround_mins
         FROM housekeeping_tasks WHERE property_id = ANY(?) AND created_at BETWEEN ? AND ? GROUP BY property_id`,
        [propIds, range.fromTs, range.toTs]
      ),
      pool.query(
        `SELECT property_id, COUNT(*)::int AS work_orders,
                SUM(CASE WHEN status IN ('OPEN', 'IN_PROGRESS') THEN 1 ELSE 0 END)::int AS open_work_orders
         FROM maintenance_requests WHERE property_id = ANY(?) AND created_at BETWEEN ? AND ? GROUP BY property_id`,
        [propIds, range.fromTs, range.toTs]
      ),
      !hasFinancialAccess
        ? Promise.resolve([])
        : pool.query(
            `SELECT s.property_id, COALESCE(SUM(ABS(m.quantity_delta) * m.unit_cost), 0)::numeric(12,2) AS consumption_cost
             FROM inventory_ledger_movements m JOIN inventory_stores s ON s.id = m.store_id
             WHERE s.property_id = ANY(?) AND m.movement_type IN ('HOUSEKEEPING_CONSUMPTION', 'MAINTENANCE_CONSUMPTION') AND m.created_at BETWEEN ? AND ?
             GROUP BY s.property_id`,
            [propIds, range.fromTs, range.toTs]
          ),
    ]);

    const byProp = (rows) => new Map(extractRows(rows).map((r) => [Number(r.property_id), r]));
    const mApt = byProp(aptRows);
    const mRes = byProp(resRows);
    const mPay = byProp(payRows);
    const mExp = byProp(expRows);
    const mHk = byProp(hkRows);
    const mMaint = byProp(maintRows);
    const mInv = byProp(invRows);

    return {
      period: { fromDate: range.fromDate, toDate: range.toDate },
      properties: props.map((p) => {
        const a = mApt.get(Number(p.id)) || {};
        const r = mRes.get(Number(p.id)) || {};
        const totalUnits = Number(a.total_units || 0);
        const occupied = Number(a.occupied_units || 0);
        const ready = Number(a.ready_units || 0);
        const hk = mHk.get(Number(p.id)) || {};
        const hkCount = Number(hk.hk_tasks || 0);
        const rev = Number(mPay.get(Number(p.id))?.revenue || 0);
        const resCount = Number(r.reservation_count || 0);

        return {
          propertyId: p.id,
          propertyName: p.name,
          propertyCode: p.code,
          propertyType: p.property_type,
          eventSpaceCount: Number(p.event_space_count || 0),
          totalUnits,
          occupiedUnits: occupied,
          readyUnits: ready,
          periodOccupiedUnits: Number(r.period_occupied_units || 0),
          periodOccupancyRatePct: totalUnits > 0 ? Number(((Number(r.period_occupied_units || 0) / totalUnits) * 100).toFixed(1)) : 0,
          occupancyRatePct: totalUnits > 0 ? Number(((occupied / totalUnits) * 100).toFixed(1)) : 0,
          readinessRatePct: totalUnits > 0 ? Number(((ready / totalUnits) * 100).toFixed(1)) : 0,
          maintenanceUnits: Number(a.maintenance_units || 0),
          reservationVolume: resCount,
          confirmedReservations: Number(r.confirmed_reservations || 0),
          completedStays: Number(r.checkouts || 0),
          cancelledReservations: Number(r.cancelled_reservations || 0),
          checkInVolume: Number(r.checkins || 0),
          checkOutVolume: Number(r.checkouts || 0),
          avgStayNights: r.avg_stay_nights || null,
          ...(hasFinancialAccess
            ? {
                revenue: rev,
                avgBookingValue: resCount > 0 ? Number((rev / resCount).toFixed(2)) : 0,
                expenses: Number(mExp.get(Number(p.id))?.expenses || 0),
                inventoryConsumptionCost: Number(mInv.get(Number(p.id))?.consumption_cost || 0),
              }
            : {}),
          hkTasks: hkCount,
          avgHkTurnaroundMins: hk.avg_turnaround_mins || null,
          inspectionFailureRatePct: hkCount > 0 ? Number(((Number(hk.failed_or_reclean || 0) / hkCount) * 100).toFixed(1)) : 0,
          workOrders: Number(mMaint.get(Number(p.id))?.work_orders || 0),
          openWorkOrders: Number(mMaint.get(Number(p.id))?.open_work_orders || 0),
        };
      }),
    };
  }

  static async getPropertyPerformanceCandles(query, user) {
    const role = this.enforceRole(user, MANAGEMENT_ROLES, 'view property performance history');
    const propId = this.resolveAuthorizedPropertyId(user, query.propertyId);
    if (!propId) throw new ValidationError('Select one authorized property to view performance history.');
    const range = resolveDateRange(query);
    const propertyRows = extractRows(await pool.query(
      'SELECT id, name, property_type FROM properties WHERE id = ? LIMIT 1', [propId]
    ));
    if (!propertyRows.length) return { period: range, candles: [], hasMeaningfulHistory: false, metric: null };
    const property = propertyRows[0];
    const isEventVenue = String(property.property_type || '').toUpperCase() === 'EVENT_VENUE';
    const sourceRows = isEventVenue
      ? extractRows(await pool.query(
          `SELECT event_date AS bucket, COUNT(*)::int AS value
           FROM event_bookings
           WHERE property_id = ? AND event_date BETWEEN ? AND ?
             AND status NOT IN ('CANCELLED', 'REJECTED')
           GROUP BY event_date ORDER BY event_date ASC`,
          [propId, range.fromDate, range.toDate]
        ))
      : extractRows(await pool.query(
          `SELECT check_in_date AS bucket, COUNT(*)::int AS value
           FROM reservations
           WHERE property_id = ? AND check_in_date BETWEEN ? AND ?
             AND status NOT IN ('CANCELLED', 'REJECTED')
           GROUP BY check_in_date ORDER BY check_in_date ASC`,
          [propId, range.fromDate, range.toDate]
        ));

    const spanDays = Math.max(1, Math.round((new Date(`${range.toDate}T00:00:00Z`) - new Date(`${range.fromDate}T00:00:00Z`)) / 86400000) + 1);
    const bucketDays = spanDays <= 7 ? 1 : spanDays <= 31 ? 7 : spanDays <= 180 ? 30 : 90;
    const grouped = new Map();
    for (const row of sourceRows) {
      const date = new Date(`${String(row.bucket).slice(0, 10)}T00:00:00Z`);
      const day = Math.floor((date - new Date(`${range.fromDate}T00:00:00Z`)) / 86400000);
      const bucketIndex = Math.floor(Math.max(0, day) / bucketDays);
      const key = `${bucketIndex}`;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push({ date: String(row.bucket).slice(0, 10), value: Number(row.value || 0) });
    }
    const candles = [...grouped.entries()].sort((a, b) => Number(a[0]) - Number(b[0])).map(([index, values]) => {
      values.sort((a, b) => a.date.localeCompare(b.date));
      const nums = values.map((item) => item.value);
      return {
        date: values[0].date,
        label: `${values[0].date} → ${values[values.length - 1].date}`,
        open: nums[0], high: Math.max(...nums), low: Math.min(...nums), close: nums[nums.length - 1],
        records: values.length,
      };
    });
    return {
      period: range,
      propertyId: propId,
      propertyName: property.name,
      propertyType: property.property_type,
      metric: isEventVenue ? 'event_booking_activity' : 'reservation_activity',
      candles,
      hasMeaningfulHistory: candles.length > 0,
      insufficientHistoryMessage: candles.length ? null : 'No historical booking records exist for this property and period yet.',
      financialAccess: FINANCIAL_MANAGEMENT_ROLES.includes(role),
    };
  }

  static async getHousekeepingAnalytics(query, user) {
    const role = this.enforceRole(user, MANAGEMENT_ROLES, 'view housekeeping analytics');
    const propId = this.resolveAuthorizedPropertyId(user, query.propertyId);
    const range = resolveDateRange(query);

    const where = ['t.created_at BETWEEN ? AND ?'];
    const params = [range.fromTs, range.toTs];
    if (propId) { where.push('t.property_id = ?'); params.push(propId); }
    if (query.category && query.category !== 'ALL') { where.push('t.category = ?'); params.push(String(query.category).toUpperCase()); }
    if (query.status && query.status !== 'ALL') { where.push('t.status = ?'); params.push(String(query.status).toUpperCase()); }
    if (query.attendantId) { where.push('t.assigned_user_id = ?'); params.push(parseInt(query.attendantId, 10)); }

    const [summaryRes, attRes, shortageRes] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS total_tasks,
                SUM(CASE WHEN t.status = 'UNASSIGNED' THEN 1 ELSE 0 END)::int AS awaiting_assignment,
                SUM(CASE WHEN t.status IN ('ASSIGNED', 'ACCEPTED', 'IN_PROGRESS') THEN 1 ELSE 0 END)::int AS in_progress,
                SUM(CASE WHEN t.status = 'AWAITING_INSPECTION' THEN 1 ELSE 0 END)::int AS awaiting_inspection,
                SUM(CASE WHEN t.status = 'COMPLETED' THEN 1 ELSE 0 END)::int AS completed,
                SUM(CASE WHEN t.expected_completion_at < NOW() AND t.status NOT IN ('COMPLETED', 'CANCELLED') THEN 1 ELSE 0 END)::int AS overdue,
                SUM(CASE WHEN t.status = 'MAINTENANCE_BLOCKED' OR t.linked_maintenance_id IS NOT NULL THEN 1 ELSE 0 END)::int AS maintenance_delays,
                SUM(COALESCE(t.reclean_count, 0))::int AS reclean_count,
                SUM(CASE WHEN t.reclean_count > 0 OR t.status IN ('INSPECTION_FAILED', 'RECLEAN_REQUIRED') THEN 1 ELSE 0 END)::int AS failed_inspections,
                ROUND(AVG(EXTRACT(EPOCH FROM (t.started_at - t.checkout_at)) / 60.0) FILTER (WHERE t.started_at IS NOT NULL AND t.checkout_at IS NOT NULL), 1) AS avg_checkout_to_start_mins,
                ROUND(AVG(EXTRACT(EPOCH FROM (t.submitted_for_inspection_at - t.started_at)) / 60.0) FILTER (WHERE t.submitted_for_inspection_at IS NOT NULL AND t.started_at IS NOT NULL), 1) AS avg_cleaning_duration_mins,
                ROUND(AVG(EXTRACT(EPOCH FROM (t.completed_at - t.checkout_at)) / 60.0) FILTER (WHERE t.completed_at IS NOT NULL AND t.checkout_at IS NOT NULL), 1) AS avg_checkout_to_ready_mins,
                SUM(CASE WHEN t.evidence_exempt = TRUE OR EXISTS (SELECT 1 FROM housekeeping_task_evidence ev WHERE ev.task_id = t.id) THEN 1 ELSE 0 END)::int AS evidence_compliant_count
         FROM housekeeping_tasks t WHERE ${where.join(' AND ')}`,
        params
      ),
      pool.query(
        `SELECT u.id AS user_id, u.name,
                COUNT(t.id)::int AS assigned_count,
                SUM(CASE WHEN t.status = 'COMPLETED' THEN 1 ELSE 0 END)::int AS completed_count,
                SUM(COALESCE(t.reclean_count, 0))::int AS reclean_count,
                ROUND(AVG(EXTRACT(EPOCH FROM (t.submitted_for_inspection_at - t.started_at)) / 60.0) FILTER (WHERE t.submitted_for_inspection_at IS NOT NULL AND t.started_at IS NOT NULL), 1) AS avg_clean_mins
         FROM housekeeping_tasks t
         JOIN users u ON u.id = t.assigned_user_id
         WHERE ${where.join(' AND ')}
         GROUP BY u.id, u.name ORDER BY completed_count DESC`,
        params
      ),
      pool.query(
        `SELECT COUNT(*)::int AS supply_shortages
         FROM inventory_material_allocations a
         WHERE a.source_module = 'HOUSEKEEPING' AND a.shortage_flag = TRUE AND a.created_at BETWEEN ? AND ? ${propId ? 'AND a.property_id = ?' : ''}`,
        propId ? [range.fromTs, range.toTs, propId] : [range.fromTs, range.toTs]
      ),
    ]);

    const s = extractRows(summaryRes)[0] || {};
    const total = Number(s.total_tasks || 0);
    const inspected = Number(s.completed || 0) + Number(s.failed_inspections || 0);

    return {
      period: { fromDate: range.fromDate, toDate: range.toDate },
      summary: {
        ...s,
        supply_shortages: extractRows(shortageRes)[0]?.supply_shortages || 0,
        inspection_pass_rate_pct: inspected > 0 ? Number(((Number(s.completed || 0) / inspected) * 100).toFixed(1)) : null,
        inspection_failure_rate_pct: inspected > 0 ? Number(((Number(s.failed_inspections || 0) / inspected) * 100).toFixed(1)) : null,
        evidence_compliance_pct: total > 0 ? Number(((Number(s.evidence_compliant_count || 0) / total) * 100).toFixed(1)) : null,
      },
      attendants: extractRows(attRes).map((a) => (role === 'OWNER' ? { name: 'Attendant (Aggregated)', assigned_count: a.assigned_count, completed_count: a.completed_count, reclean_count: a.reclean_count, avg_clean_mins: a.avg_clean_mins } : a)),
    };
  }

  static async getMaintenanceAnalytics(query, user) {
    const role = this.enforceRole(user, MANAGEMENT_ROLES, 'view maintenance analytics');
    const propId = this.resolveAuthorizedPropertyId(user, query.propertyId);
    const range = resolveDateRange(query);

    const where = ['m.created_at BETWEEN ? AND ?'];
    const params = [range.fromTs, range.toTs];
    if (propId) { where.push('m.property_id = ?'); params.push(propId); }
    if (query.category && query.category !== 'ALL') { where.push('m.category = ?'); params.push(String(query.category).toUpperCase()); }

    const [summaryRes, catRes, dispRes, techRes] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS total_work_orders,
                SUM(CASE WHEN m.status = 'OPEN' THEN 1 ELSE 0 END)::int AS open_count,
                SUM(CASE WHEN m.status = 'IN_PROGRESS' THEN 1 ELSE 0 END)::int AS in_progress_count,
                SUM(CASE WHEN m.status = 'RESOLVED' THEN 1 ELSE 0 END)::int AS resolved_count,
                SUM(CASE WHEN m.status = 'CANCELLED' THEN 1 ELSE 0 END)::int AS cancelled_count,
                SUM(CASE WHEN m.blocking_unit = 1 AND m.status IN ('OPEN', 'IN_PROGRESS') THEN 1 ELSE 0 END)::int AS active_blocking_units,
                COALESCE(SUM(COALESCE(m.actual_cost, m.estimated_cost, 0)), 0)::numeric(12,2) AS total_maintenance_cost,
                ROUND(AVG(EXTRACT(EPOCH FROM (m.resolved_at - m.created_at)) / 3600.0) FILTER (WHERE m.resolved_at IS NOT NULL), 1) AS avg_resolution_hours
         FROM maintenance_requests m WHERE ${where.join(' AND ')}`,
        params
      ),
      pool.query(
        `SELECT m.category, COUNT(*)::int AS count,
                COALESCE(SUM(COALESCE(m.actual_cost, m.estimated_cost, 0)), 0)::numeric(12,2) AS cost
         FROM maintenance_requests m WHERE ${where.join(' AND ')} GROUP BY m.category ORDER BY count DESC`,
        params
      ),
      pool.query(
        `SELECT COUNT(d.id)::int AS total_dispatches,
                SUM(CASE WHEN d.acceptance_status = 'ACCEPTED' THEN 1 ELSE 0 END)::int AS accepted_dispatches,
                SUM(CASE WHEN d.acceptance_status = 'REJECTED' THEN 1 ELSE 0 END)::int AS rejected_dispatches,
                SUM(CASE WHEN d.acceptance_status = 'PENDING_ACCEPTANCE' AND d.created_at < NOW() - INTERVAL '30 minutes' AND m.status IN ('OPEN', 'IN_PROGRESS') THEN 1 ELSE 0 END)::int AS overdue_dispatches,
                ROUND(AVG(EXTRACT(EPOCH FROM (d.accepted_at - d.created_at)) / 60.0) FILTER (WHERE d.accepted_at IS NOT NULL AND d.created_at IS NOT NULL), 1) AS avg_acceptance_mins,
                ROUND(AVG(EXTRACT(EPOCH FROM (d.arrived_at - d.accepted_at)) / 60.0) FILTER (WHERE d.arrived_at IS NOT NULL AND d.accepted_at IS NOT NULL), 1) AS avg_arrival_mins,
                (SELECT COUNT(*)::int FROM maintenance_geofence_exceptions ge JOIN maintenance_requests mr ON mr.id = ge.maintenance_id WHERE ge.created_at BETWEEN ? AND ? ${propId ? 'AND mr.property_id = ?' : ''}) AS geofence_exceptions_count
         FROM maintenance_dispatches d
         JOIN maintenance_requests m ON m.id = d.maintenance_id
         WHERE ${where.join(' AND ')}`,
        [...params, ...(propId ? [range.fromTs, range.toTs, propId] : [range.fromTs, range.toTs])]
      ),
      pool.query(
        `SELECT u.id AS user_id, u.name,
                COUNT(m.id)::int AS assigned_count,
                SUM(CASE WHEN m.status = 'RESOLVED' THEN 1 ELSE 0 END)::int AS resolved_count
         FROM maintenance_requests m
         JOIN users u ON u.id = m.assigned_to_id
         WHERE ${where.join(' AND ')} GROUP BY u.id, u.name ORDER BY resolved_count DESC`,
        params
      ),
    ]);

    const hasFinancialAccess = FINANCIAL_MANAGEMENT_ROLES.includes(role);
    const summaryRow = { ...(extractRows(summaryRes)[0] || {}) };
    const categoryRows = extractRows(catRes).map((c) => {
      if (hasFinancialAccess) return c;
      const { cost, ...rest } = c;
      return rest;
    });
    if (!hasFinancialAccess) delete summaryRow.total_maintenance_cost;

    return {
      period: { fromDate: range.fromDate, toDate: range.toDate },
      summary: summaryRow,
      byCategory: categoryRows,
      dispatchMetrics: extractRows(dispRes)[0] || {},
      technicianWorkload: extractRows(techRes).map((t) => (role === 'OWNER' ? { name: 'Technician (Aggregated)', assigned_count: t.assigned_count, resolved_count: t.resolved_count } : t)),
    };
  }

  static async getWorkforceAnalytics(query, user) {
    const role = this.enforceRole(user, MANAGEMENT_ROLES, 'view workforce analytics');
    const propId = this.resolveAuthorizedPropertyId(user, query.propertyId);
    const range = resolveDateRange(query);

    const pClause = propId ? 'AND (u.property_id = ? OR u.property_id IS NULL)' : '';
    const pParams = propId ? [propId] : [];

    const [empRes, shiftRes, attRes, hkRes, maintRes] = await Promise.all([
      pool.query(
        `SELECT e.id AS employee_id, e.user_id, e.job_title, e.employment_status, u.name, u.role
         FROM employees e
         JOIN users u ON u.id = e.user_id
         WHERE e.employment_status = 'ACTIVE' ${pClause}
         ORDER BY u.name ASC`,
        pParams
      ),
      pool.query(
        `SELECT employee_id, COUNT(*)::int AS scheduled_shifts
         FROM workforce_shifts WHERE shift_date BETWEEN ? AND ? ${propId ? 'AND property_id = ?' : ''}
         GROUP BY employee_id`,
        propId ? [range.fromDate, range.toDate, propId] : [range.fromDate, range.toDate]
      ).catch(() => []),
      pool.query(
        `SELECT employee_id, COUNT(*)::int AS attendance_days
         FROM attendance_records WHERE work_date BETWEEN ? AND ?
         GROUP BY employee_id`,
        [range.fromDate, range.toDate]
      ).catch(() => []),
      pool.query(
        `SELECT assigned_user_id, COUNT(*)::int AS hk_assigned,
                SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END)::int AS hk_completed
         FROM housekeeping_tasks WHERE created_at BETWEEN ? AND ? ${propId ? 'AND property_id = ?' : ''}
         GROUP BY assigned_user_id`,
        propId ? [range.fromTs, range.toTs, propId] : [range.fromTs, range.toTs]
      ),
      pool.query(
        `SELECT assigned_to_id, COUNT(*)::int AS maint_assigned,
                SUM(CASE WHEN status = 'RESOLVED' THEN 1 ELSE 0 END)::int AS maint_resolved
         FROM maintenance_requests WHERE created_at BETWEEN ? AND ? ${propId ? 'AND property_id = ?' : ''}
         GROUP BY assigned_to_id`,
        propId ? [range.fromTs, range.toTs, propId] : [range.fromTs, range.toTs]
      ),
    ]);

    const mShift = new Map(extractRows(shiftRes).map((r) => [Number(r.employee_id), Number(r.scheduled_shifts)]));
    const mAtt = new Map(extractRows(attRes).map((r) => [Number(r.employee_id), Number(r.attendance_days)]));
    const mHk = new Map(extractRows(hkRes).map((r) => [Number(r.assigned_user_id), r]));
    const mMaint = new Map(extractRows(maintRes).map((r) => [Number(r.assigned_to_id), r]));

    const staff = extractRows(empRes).map((e) => {
      const hk = mHk.get(Number(e.user_id)) || {};
      const mt = mMaint.get(Number(e.user_id)) || {};
      const assigned = Number(hk.hk_assigned || 0) + Number(mt.maint_assigned || 0);
      const completed = Number(hk.hk_completed || 0) + Number(mt.maint_resolved || 0);
      return {
        ...(role === 'OWNER' ? { role: e.role, jobTitle: e.job_title } : { userId: e.user_id, name: e.name, role: e.role, jobTitle: e.job_title }),
        scheduledShifts: mShift.get(Number(e.employee_id)) || 0,
        attendanceDays: mAtt.get(Number(e.employee_id)) || 0,
        tasksAssigned: assigned,
        tasksCompleted: completed,
        completionRatePct: assigned > 0 ? Number(((completed / assigned) * 100).toFixed(1)) : null,
      };
    });

    return {
      period: { fromDate: range.fromDate, toDate: range.toDate },
      totalActiveStaff: staff.length,
      totalScheduledShifts: staff.reduce((acc, s) => acc + s.scheduledShifts, 0),
      totalAttendancePunches: staff.reduce((acc, s) => acc + s.attendanceDays, 0),
      staff: role === 'OWNER'
        ? staff.map((s, idx) => ({ label: `Staff #${idx + 1} (${s.jobTitle || s.role})`, ...s }))
        : staff,
    };
  }

  static async getInventoryProcurementAnalytics(query, user) {
    const role = this.enforceRole(user, MANAGEMENT_ROLES, 'view inventory and procurement analytics');
    const hasFinancialAccess = FINANCIAL_MANAGEMENT_ROLES.includes(role);
    const propId = this.resolveAuthorizedPropertyId(user, query.propertyId);
    const range = resolveDateRange(query);

    const storeFilter = propId ? 'AND s.property_id = ?' : '';
    const pFilter = propId ? 'AND property_id = ?' : '';

    const [valRes, consRes, alertRes, prRes, poRes, grnRes, invRes] = await Promise.all([
      pool.query(
        `SELECT COUNT(DISTINCT b.item_id)::int AS stocked_skus,
                COALESCE(SUM(b.quantity_on_hand * i.unit_cost), 0)::numeric(12,2) AS stock_valuation
         FROM inventory_stock_balances b
         JOIN inventory_items i ON i.id = b.item_id
         JOIN inventory_stores s ON s.id = b.store_id
         WHERE i.is_active = TRUE ${storeFilter}`,
        propId ? [propId] : []
      ),
      pool.query(
        `SELECT m.movement_type, COUNT(*)::int AS count,
                COALESCE(SUM(ABS(m.quantity_delta)), 0)::numeric(12,2) AS total_qty,
                COALESCE(SUM(ABS(m.quantity_delta) * m.unit_cost), 0)::numeric(12,2) AS total_value
         FROM inventory_ledger_movements m
         JOIN inventory_stores s ON s.id = m.store_id
         WHERE m.created_at BETWEEN ? AND ? ${storeFilter}
         GROUP BY m.movement_type`,
        propId ? [range.fromTs, range.toTs, propId] : [range.fromTs, range.toTs]
      ),
      pool.query(
        `SELECT alert_type, COUNT(*)::int AS count
         FROM inventory_alerts a JOIN inventory_stores s ON s.id = a.store_id
         WHERE a.status = 'ACTIVE' ${storeFilter}
         GROUP BY alert_type`,
        propId ? [propId] : []
      ),
      pool.query(
        `SELECT status, COUNT(*)::int AS count, COALESCE(SUM(estimated_total_cost), 0)::numeric(12,2) AS total
         FROM purchase_requests WHERE created_at BETWEEN ? AND ? ${pFilter} GROUP BY status`,
        propId ? [range.fromTs, range.toTs, propId] : [range.fromTs, range.toTs]
      ),
      pool.query(
        `SELECT status, COUNT(*)::int AS count, COALESCE(SUM(total_amount), 0)::numeric(12,2) AS total
         FROM purchase_orders WHERE created_at BETWEEN ? AND ? ${pFilter} GROUP BY status`,
        propId ? [range.fromTs, range.toTs, propId] : [range.fromTs, range.toTs]
      ),
      pool.query(
        `SELECT COUNT(*)::int AS grn_count,
                SUM(CASE WHEN delivery_status = 'PARTIAL' THEN 1 ELSE 0 END)::int AS partial_deliveries,
                COALESCE(SUM(total_accepted_value), 0)::numeric(12,2) AS total_received_value
         FROM goods_receipts WHERE received_at BETWEEN ? AND ? ${pFilter}`,
        propId ? [range.fromTs, range.toTs, propId] : [range.fromTs, range.toTs]
      ),
      pool.query(
        `SELECT COUNT(*)::int AS invoice_count,
                COALESCE(SUM(invoiced_amount), 0)::numeric(12,2) AS invoiced_total,
                COALESCE(SUM(CASE WHEN expense_id IS NULL THEN invoiced_amount ELSE 0 END), 0)::numeric(12,2) AS unposted_invoices_total
         FROM procurement_supplier_invoices WHERE created_at BETWEEN ? AND ? ${pFilter}`,
        propId ? [range.fromTs, range.toTs, propId] : [range.fromTs, range.toTs]
      ),
    ]);

    const valRow = extractRows(valRes)[0] || { stocked_skus: 0, stock_valuation: 0 };
    const grnRow = extractRows(grnRes)[0] || {};
    const movements = extractRows(consRes);
    const prs = extractRows(prRes);
    const pos = extractRows(poRes);

    if (!hasFinancialAccess) {
      return {
        period: { fromDate: range.fromDate, toDate: range.toDate },
        valuation: { stocked_skus: valRow.stocked_skus ?? 0 },
        movementsByType: movements.map(({ total_value, ...rest }) => rest),
        activeAlerts: extractRows(alertRes),
        purchaseRequests: prs.map(({ total, ...rest }) => rest),
        purchaseOrders: pos.map(({ total, ...rest }) => rest),
        goodsReceipts: {
          grn_count: grnRow.grn_count ?? 0,
          partial_deliveries: grnRow.partial_deliveries ?? 0,
        },
      };
    }

    return {
      period: { fromDate: range.fromDate, toDate: range.toDate },
      valuation: valRow,
      movementsByType: movements,
      activeAlerts: extractRows(alertRes),
      purchaseRequests: prs,
      purchaseOrders: pos,
      goodsReceipts: grnRow,
      invoices: extractRows(invRes)[0] || {},
    };
  }

  static async getFinancialCostAnalytics(query, user) {
    this.enforceRole(user, FINANCIAL_MANAGEMENT_ROLES, 'view financial and operational cost analytics');
    const propId = this.resolveAuthorizedPropertyId(user, query.propertyId);
    const range = resolveDateRange(query);

    const pFilter = propId ? 'AND property_id = ?' : '';
    const rangeParams = propId ? [range.fromTs, range.toTs, propId] : [range.fromTs, range.toTs];
    const dateParams = propId ? [range.fromDate, range.toDate, propId] : [range.fromDate, range.toDate];

    const [revRes, expRes, expByPropRes, poCommitRes, invLiabRes, unitCountsRes] = await Promise.all([
      pool.query(
        `SELECT COALESCE(SUM(CASE WHEN pt.status IN ('SUCCESS', 'PARTIALLY_REFUNDED') AND pt.amount > 0 THEN GREATEST(0, pt.amount - COALESCE(pt.refund_amount, 0)) ELSE 0 END), 0)::numeric(12,2) AS cash_revenue_collected
         FROM payment_transactions pt JOIN reservations r ON r.id = pt.reservation_id
         WHERE pt.created_at BETWEEN ? AND ? ${propId ? 'AND r.property_id = ?' : ''}`,
        rangeParams
      ),
      pool.query(
        `SELECT category,
                COALESCE(SUM(CASE WHEN status = 'APPROVED' THEN amount ELSE 0 END), 0)::numeric(12,2) AS approved_amount,
                COALESCE(SUM(CASE WHEN status IN ('DRAFT', 'RECORDED') THEN amount ELSE 0 END), 0)::numeric(12,2) AS pending_approval_amount
         FROM expenses WHERE expense_date BETWEEN ? AND ? AND status != 'VOIDED' ${pFilter}
         GROUP BY category`,
        dateParams
      ),
      pool.query(
        `SELECT p.id AS property_id, p.name AS property_name,
                COALESCE(SUM(e.amount), 0)::numeric(12,2) AS total_expenses
         FROM properties p
         LEFT JOIN expenses e ON e.property_id = p.id AND e.status != 'VOIDED' AND e.expense_date BETWEEN ? AND ?
         WHERE 1=1 ${propId ? 'AND p.id = ?' : ''}
         GROUP BY p.id, p.name ORDER BY total_expenses DESC`,
        dateParams
      ),
      pool.query(
        `SELECT COALESCE(SUM(total_amount), 0)::numeric(12,2) AS open_po_commitments
         FROM purchase_orders WHERE status IN ('APPROVED', 'SENT_TO_SUPPLIER', 'PARTIALLY_RECEIVED') ${pFilter}`,
        propId ? [propId] : []
      ),
      pool.query(
        `SELECT COALESCE(SUM(invoiced_amount), 0)::numeric(12,2) AS outstanding_supplier_invoices
         FROM procurement_supplier_invoices WHERE status NOT IN ('PAID', 'CANCELLED') ${pFilter}`,
        propId ? [propId] : []
      ),
      pool.query(
        `SELECT (SELECT COUNT(*)::int FROM apartments WHERE status = 'OCCUPIED' ${pFilter}) AS occupied_units,
                (SELECT COUNT(*)::int FROM housekeeping_tasks WHERE status = 'COMPLETED' AND completed_at BETWEEN ? AND ? ${pFilter}) AS completed_turnovers`,
        propId ? [propId, range.fromTs, range.toTs, propId] : [range.fromTs, range.toTs]
      ),
    ]);

    const expCats = extractRows(expRes);
    const totalApprovedExp = expCats.reduce((acc, c) => acc + Number(c.approved_amount || 0), 0);
    const counts = extractRows(unitCountsRes)[0] || {};

    return {
      period: { fromDate: range.fromDate, toDate: range.toDate },
      cashRevenueCollected: Number(extractRows(revRes)[0]?.cash_revenue_collected || 0),
      totalApprovedExpenses: Number(totalApprovedExp.toFixed(2)),
      openPurchaseCommitments: Number(extractRows(poCommitRes)[0]?.open_po_commitments || 0),
      outstandingSupplierInvoices: Number(extractRows(invLiabRes)[0]?.outstanding_supplier_invoices || 0),
      costPerOccupiedUnit: Number(counts.occupied_units || 0) > 0 ? Number((totalApprovedExp / Number(counts.occupied_units)).toFixed(2)) : null,
      costPerCompletedTurnover: Number(counts.completed_turnovers || 0) > 0 ? Number((totalApprovedExp / Number(counts.completed_turnovers)).toFixed(2)) : null,
      expensesByCategory: expCats,
      expensesByProperty: extractRows(expByPropRes),
    };
  }

  static async getOperationalBottlenecks(query, user) {
    this.enforceRole(user, MANAGEMENT_ROLES, 'view operational bottlenecks');
    const propId = this.resolveAuthorizedPropertyId(user, query.propertyId);
    const pFilter = propId ? 'AND property_id = ?' : '';
    const pParams = propId ? [propId] : [];

    const [overdueHk, failedHk, blockedMaint, overdueDisp, lowStock, pendingPr] = await Promise.all([
      pool.query(
        `SELECT id, task_code, property_id, apartment_id, expected_completion_at FROM housekeeping_tasks
         WHERE expected_completion_at < NOW() AND status NOT IN ('COMPLETED', 'CANCELLED') ${pFilter} LIMIT 10`,
        pParams
      ),
      pool.query(
        `SELECT id, task_code, property_id, reclean_count FROM housekeeping_tasks
         WHERE reclean_count > 0 AND status NOT IN ('COMPLETED', 'CANCELLED') ${pFilter} LIMIT 10`,
        pParams
      ),
      pool.query(
        `SELECT id, issue_code, issue_title, property_id, apartment_id FROM maintenance_requests
         WHERE blocking_unit = 1 AND status IN ('OPEN', 'IN_PROGRESS') ${pFilter} LIMIT 10`,
        pParams
      ),
      pool.query(
        `SELECT d.id, d.maintenance_id, m.issue_code, m.property_id
         FROM maintenance_dispatches d JOIN maintenance_requests m ON m.id = d.maintenance_id
         WHERE d.acceptance_status = 'PENDING_ACCEPTANCE' AND d.created_at < NOW() - INTERVAL '30 minutes' AND m.status IN ('OPEN', 'IN_PROGRESS') ${propId ? 'AND m.property_id = ?' : ''} LIMIT 10`,
        pParams
      ),
      pool.query(
        `SELECT a.id, a.alert_type, i.name AS item_name, s.name AS store_name, a.current_quantity
         FROM inventory_alerts a JOIN inventory_items i ON i.id = a.item_id JOIN inventory_stores s ON s.id = a.store_id
         WHERE a.status = 'ACTIVE' ${propId ? 'AND s.property_id = ?' : ''} LIMIT 10`,
        pParams
      ),
      pool.query(
        `SELECT id, pr_code, estimated_total_cost, property_id FROM purchase_requests
         WHERE status = 'SUBMITTED' ${pFilter} LIMIT 10`,
        pParams
      ),
    ]);

    const bottlenecks = [];
    for (const r of extractRows(overdueHk)) {
      bottlenecks.push({ severity: 'HIGH', type: 'OVERDUE_HOUSEKEEPING', title: `Overdue Turnover ${r.task_code}`, route: '/app/inspection', referenceId: r.id });
    }
    for (const r of extractRows(failedHk)) {
      bottlenecks.push({ severity: 'MEDIUM', type: 'RECLEAN_REQUIRED', title: `Repeated Inspection Failure (${r.task_code}, x${r.reclean_count})`, route: '/app/inspection', referenceId: r.id });
    }
    for (const r of extractRows(blockedMaint)) {
      bottlenecks.push({ severity: 'CRITICAL', type: 'MAINTENANCE_BLOCKED_UNIT', title: `Unit Blocked by ${r.issue_code}: ${r.issue_title}`, route: '/app/maintenance', referenceId: r.id });
    }
    for (const r of extractRows(overdueDisp)) {
      bottlenecks.push({ severity: 'HIGH', type: 'OVERDUE_DISPATCH', title: `Overdue Technician Dispatch on ${r.issue_code}`, route: '/app/maintenance', referenceId: r.maintenance_id });
    }
    for (const r of extractRows(lowStock)) {
      bottlenecks.push({ severity: 'HIGH', type: r.alert_type, title: `${r.alert_type}: ${r.item_name} at ${r.store_name} (${r.current_quantity})`, route: '/app/inventory', referenceId: r.id });
    }
    for (const r of extractRows(pendingPr)) {
      bottlenecks.push({ severity: 'MEDIUM', type: 'PENDING_PR_APPROVAL', title: `Purchase Request ${r.pr_code} awaiting approval (NGN ${r.estimated_total_cost})`, route: '/app/inventory', referenceId: r.id });
    }

    return { count: bottlenecks.length, bottlenecks };
  }

  static async getFrontOfficeDashboard(query, user) {
    this.enforceRole(user, FRONT_OFFICE_ROLES, 'view front-office analytics');
    const propId = this.resolveAuthorizedPropertyId(user, query.propertyId);
    const pFilter = propId ? 'AND property_id = ?' : '';
    const pParams = propId ? [propId] : [];
    const todayStr = new Date().toISOString().slice(0, 10);

    const [aptRes, todayRes, delayedArrRes] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS total_units,
                SUM(CASE WHEN status = 'OCCUPIED' THEN 1 ELSE 0 END)::int AS occupied,
                SUM(CASE WHEN status IN ('AVAILABLE', 'READY') AND housekeeping_status = 'INSPECTED_READY' AND maintenance_status = 'OPERATIONAL' THEN 1 ELSE 0 END)::int AS ready_for_checkin,
                SUM(CASE WHEN housekeeping_status = 'DIRTY' THEN 1 ELSE 0 END)::int AS awaiting_cleaning,
                SUM(CASE WHEN housekeeping_status = 'CLEANED' THEN 1 ELSE 0 END)::int AS awaiting_inspection,
                SUM(CASE WHEN status = 'MAINTENANCE' OR maintenance_status != 'OPERATIONAL' THEN 1 ELSE 0 END)::int AS maintenance_blocked
         FROM apartments WHERE is_active = TRUE ${pFilter}`,
        pParams
      ),
      pool.query(
        `SELECT SUM(CASE WHEN check_in_date = ? AND status IN ('CONFIRMED', 'CHECKED_IN') THEN 1 ELSE 0 END)::int AS todays_arrivals,
                SUM(CASE WHEN check_out_date = ? AND status IN ('CHECKED_IN', 'COMPLETED') THEN 1 ELSE 0 END)::int AS todays_departures
         FROM reservations WHERE 1=1 ${pFilter}`,
        propId ? [todayStr, todayStr, propId] : [todayStr, todayStr]
      ),
      pool.query(
        `SELECT r.id, r.reservation_code, r.tenant_name, a.unit_number, a.status AS unit_status, a.housekeeping_status, a.maintenance_status
         FROM reservations r JOIN apartments a ON a.id = r.apartment_id
         WHERE r.status = 'CONFIRMED' AND r.check_in_date <= ?
           AND (a.housekeeping_status != 'INSPECTED_READY' OR a.maintenance_status != 'OPERATIONAL')
           ${propId ? 'AND r.property_id = ?' : ''}`,
        propId ? [todayStr, propId] : [todayStr]
      ),
    ]);

    return {
      date: todayStr,
      units: extractRows(aptRes)[0] || {},
      movements: extractRows(todayRes)[0] || {},
      delayedArrivals: extractRows(delayedArrRes),
    };
  }

  static async getMyPersonalPerformance(user) {
    if (!user?.id) throw new ForbiddenError('Authentication required.');
    const [hkRes, maintRes, attRes] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS assigned_hk,
                SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END)::int AS completed_hk,
                SUM(CASE WHEN status IN ('ASSIGNED', 'ACCEPTED', 'IN_PROGRESS', 'RECLEAN_REQUIRED') THEN 1 ELSE 0 END)::int AS active_hk
         FROM housekeeping_tasks WHERE assigned_user_id = ?`,
        [user.id]
      ),
      pool.query(
        `SELECT COUNT(*)::int AS assigned_maint,
                SUM(CASE WHEN status = 'RESOLVED' THEN 1 ELSE 0 END)::int AS resolved_maint,
                SUM(CASE WHEN status IN ('OPEN', 'IN_PROGRESS') THEN 1 ELSE 0 END)::int AS active_maint
         FROM maintenance_requests WHERE assigned_to_id = ?`,
        [user.id]
      ),
      pool.query(
        `SELECT COUNT(*)::int AS attendance_days
         FROM attendance_records ar JOIN employees e ON e.id = ar.employee_id
         WHERE e.user_id = ? AND ar.work_date >= CURRENT_DATE - INTERVAL '30 days'`,
        [user.id]
      ).catch(() => []),
    ]);

    return {
      userId: user.id,
      name: user.name,
      role: user.role,
      housekeeping: extractRows(hkRes)[0] || {},
      maintenance: extractRows(maintRes)[0] || {},
      attendanceLast30Days: extractRows(attRes)[0]?.attendance_days || 0,
    };
  }

  static async exportManagementReport({ reportType = 'executive', format = 'pdf', propertyId, preset, fromDate, toDate }, user, req = null) {
    const role = this.enforceRole(user, MANAGEMENT_ROLES, 'export management reports');
    const propId = this.resolveAuthorizedPropertyId(user, propertyId);
    const type = String(reportType || 'executive').toLowerCase();
    if (role === 'SUPER_ADMIN' && type === 'financial') {
      throw new ForbiddenError("Access denied: Role 'SUPER_ADMIN' is not authorized to export financial reports.");
    }
    const fmt = String(format || 'pdf').toLowerCase();
    if (!['pdf', 'csv'].includes(fmt)) throw new ValidationError('format must be pdf or csv.');

    let payload;
    if (type === 'property') payload = await this.getPropertyComparison({ propertyId, preset, fromDate, toDate }, user);
    else if (type === 'housekeeping') payload = await this.getHousekeepingAnalytics({ propertyId, preset, fromDate, toDate }, user);
    else if (type === 'maintenance') payload = await this.getMaintenanceAnalytics({ propertyId, preset, fromDate, toDate }, user);
    else if (type === 'workforce') payload = await this.getWorkforceAnalytics({ propertyId, preset, fromDate, toDate }, user);
    else if (type === 'inventory' || type === 'procurement') payload = await this.getInventoryProcurementAnalytics({ propertyId, preset, fromDate, toDate }, user);
    else if (type === 'financial') payload = await this.getFinancialCostAnalytics({ propertyId, preset, fromDate, toDate }, user);
    else payload = await this.getExecutiveDashboard({ propertyId, preset, fromDate, toDate }, user);

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'MANAGEMENT_REPORT_EXPORTED',
      entityType: 'management_report',
      entityId: type,
      newValues: { reportType: type, format: fmt, propertyScopeId: propId },
    }).catch(() => {});

    if (fmt === 'csv') {
      const sanitizeCsv = (val) => {
        const s = String(val ?? '');
        const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
        return `"${safe.replace(/"/g, '""')}"`;
      };
      const lines = [
        `"Report Type",${sanitizeCsv(type.toUpperCase())}`,
        `"Generated At",${sanitizeCsv(new Date().toISOString())}`,
        `"Period",${sanitizeCsv(`${payload.period?.fromDate || ''} to ${payload.period?.toDate || ''}`)}`,
        `"Property Scope",${sanitizeCsv(propId ? `Property #${propId}` : 'All Authorized Properties')}`,
        '',
        '"Metric","Value"',
      ];
      const flatten = (obj, prefix = '') => {
        for (const [k, v] of Object.entries(obj || {})) {
          if (v !== null && typeof v === 'object' && !Array.isArray(v)) flatten(v, `${prefix}${k}.`);
          else if (!Array.isArray(v)) lines.push(`${sanitizeCsv(`${prefix}${k}`)},${sanitizeCsv(v)}`);
        }
      };
      flatten(payload);
      const { buildDownloadFilename } = require('../../core/utils/downloadFilename');
      const analyticsTitles = {
        executive: 'Executive_Operations_Dashboard',
        property: 'Property_Comparison_Report',
        housekeeping: 'Housekeeping_Performance_Report',
        maintenance: 'Maintenance_Work_Order_Report',
        workforce: 'Workforce_Performance_Report',
        inventory: 'Inventory_Stock_Movement_Report',
        procurement: 'Procurement_Analytics_Report',
        financial: 'Financial_Cost_Analytics_Report',
      };
      const filename = buildDownloadFilename({
        title: analyticsTitles[String(type).toLowerCase()] || `Operations_${type}_Report`,
        filter: propId ? `Property_${propId}` : '',
        startDate: payload.period?.fromDate,
        endDate: payload.period?.toDate,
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

      doc.fontSize(16).text('BFA APARTMENTS MANAGEMENT SYSTEM');
      doc.fontSize(13).text(`Management Report: ${type.toUpperCase()}`);
      doc.moveDown(0.5);
      doc.fontSize(10).text(`Generated: ${new Date().toISOString()}`);
      doc.text(`Reporting Period: ${payload.period?.fromDate || ''} to ${payload.period?.toDate || ''}`);
      doc.text(`Property Scope: ${propId ? `Property #${propId}` : 'All Authorized Properties'}`);
      doc.text(`Generated By: ${user.name || user.email} (${user.role})`);
      doc.moveDown(1);

      const printObj = (obj, indent = 0) => {
        for (const [k, v] of Object.entries(obj || {})) {
          if (k === 'period') continue;
          if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
            doc.fontSize(11).text(`${'  '.repeat(indent)}${k.toUpperCase()}:`, { underline: true });
            printObj(v, indent + 1);
            doc.moveDown(0.3);
          } else if (Array.isArray(v)) {
            doc.fontSize(10).text(`${'  '.repeat(indent)}${k} (${v.length} rows):`);
            v.slice(0, 15).forEach((row) => {
              doc.fontSize(8.5).text(`${'  '.repeat(indent + 1)}• ${JSON.stringify(row)}`);
            });
            doc.moveDown(0.3);
          } else {
            doc.fontSize(10).text(`${'  '.repeat(indent)}${k}: ${v ?? 'N/A'}`);
          }
        }
      };
      printObj(payload);
      doc.end();
    });

    const { buildDownloadFilename } = require('../../core/utils/downloadFilename');
    const analyticsTitles = {
      executive: 'Executive_Operations_Dashboard',
      property: 'Property_Comparison_Report',
      housekeeping: 'Housekeeping_Performance_Report',
      maintenance: 'Maintenance_Work_Order_Report',
      workforce: 'Workforce_Performance_Report',
      inventory: 'Inventory_Stock_Movement_Report',
      procurement: 'Procurement_Analytics_Report',
      financial: 'Financial_Cost_Analytics_Report',
    };
    const filename = buildDownloadFilename({
      title: analyticsTitles[String(type).toLowerCase()] || `Operations_${type}_Report`,
      filter: propId ? `Property_${propId}` : '',
      startDate: payload.period?.fromDate,
      endDate: payload.period?.toDate,
      extension: 'pdf',
    });
    return { contentType: 'application/pdf', filename, buffer: pdfBuf };
  }
}

module.exports = OperationsAnalyticsService;
