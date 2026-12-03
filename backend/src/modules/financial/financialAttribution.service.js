const crypto = require('crypto');
const pool = require('../../db/pool');
const AuditService = require('../../core/audit/audit.service');
const NotificationsService = require('../notifications/notifications.service');
const {
  ForbiddenError,
  NotFoundError,
  ValidationError,
  ConflictError,
} = require('../../core/errors/apiError');

const PERSONAL_ONLY_ROLES = ['STAFF', 'RECEPTIONIST', 'AGENT'];
const MANAGEMENT_FINANCE_ROLES = ['OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];
const TRANSFER_ACTION_ROLES = ['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];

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
   * Record immutable initial financial attribution inside the reservation creation transaction.
   */
  static async recordInitialAttribution(
    {
      reservationId,
      source = 'DIRECT',
      agentId = null,
      createdByUserId = null,
      actorRole = null,
      operationalAssigneeId = null,
      effectiveAt = null,
      req = null,
    },
    conn = pool
  ) {
    const existing = rowsOf(
      await conn.query(
        `SELECT id FROM reservation_attribution_events
         WHERE reservation_id = ? AND event_type IN ('INITIAL_ATTRIBUTION', 'HISTORICAL_BACKFILL')
         LIMIT 1`,
        [reservationId]
      )
    );
    if (existing.length > 0) {
      return existing[0];
    }

    const cleanRole = String(actorRole || '').toUpperCase();
    let creditedUserId = null;
    let creditedAgentId = agentId ? Number(agentId) : null;
    let attributionStatus = 'UNATTRIBUTED';
    let attributionType = 'BACKFILL_UNATTRIBUTED';
    let provenance = 'PUBLIC_GUEST_ONLINE';
    let notes = 'Public or unattributed reservation creation.';

    if (creditedAgentId) {
      const agentUsers = rowsOf(
        await conn.query('SELECT id FROM users WHERE agent_id = ? ORDER BY id ASC LIMIT 1', [creditedAgentId])
      );
      creditedUserId = agentUsers[0]?.id ? Number(agentUsers[0].id) : null;
      attributionStatus = 'ATTRIBUTED';
      attributionType = 'AGENT_ORIGINATED';
      provenance = 'RESERVATION_CREATE_AGENT';
      notes = `Initial attribution to originating agent #${creditedAgentId}.`;
    } else if (createdByUserId && cleanRole !== 'PUBLIC_GUEST' && cleanRole !== 'SUPER_ADMIN') {
      creditedUserId = Number(createdByUserId);
      attributionStatus = 'ATTRIBUTED';
      attributionType = 'STAFF_GENERATED';
      provenance = 'RESERVATION_CREATE_STAFF';
      notes = `Initial attribution to originating staff user #${creditedUserId}.`;
    }

    const effExpr = effectiveAt ? new Date(effectiveAt).toISOString() : new Date().toISOString();

    const insertedAttr = rowsOf(
      await conn.query(
        `INSERT INTO reservation_financial_attributions (
           reservation_id, original_source, original_credited_user_id, original_credited_agent_id,
           credited_user_id, credited_agent_id, attribution_status, attribution_type,
           allocation_pct, effective_from, is_active, provenance, notes, created_by_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 100.00, ?, TRUE, ?, ?, ?)
         RETURNING *`,
        [
          reservationId,
          String(source || 'DIRECT').toUpperCase(),
          creditedUserId,
          creditedAgentId,
          creditedUserId,
          creditedAgentId,
          attributionStatus,
          attributionType,
          effExpr,
          provenance,
          notes,
          createdByUserId ? Number(createdByUserId) : null,
        ]
      )
    )[0];

    await conn.query(
      `INSERT INTO reservation_attribution_events (
         reservation_id, event_type, original_source, new_user_id, new_agent_id,
         operational_assignee_id, allocation_pct, effective_at, reason, explanation,
         initiated_by_id, audit_reference
       ) VALUES (?, 'INITIAL_ATTRIBUTION', ?, ?, ?, ?, 100.00, ?, ?, ?, ?, ?)`,
      [
        reservationId,
        String(source || 'DIRECT').toUpperCase(),
        creditedUserId,
        creditedAgentId,
        operationalAssigneeId ? Number(operationalAssigneeId) : null,
        effExpr,
        provenance,
        notes,
        createdByUserId ? Number(createdByUserId) : null,
        req?.id ? String(req.id) : null,
      ]
    );

    return insertedAttr;
  }

  /**
   * Append an operational reassignment event without altering financial credit.
   */
  static async recordOperationalReassignment(
    { reservationId, previousAssigneeId = null, newAssigneeId, actorId = null, reason = null },
    conn = pool
  ) {
    if (!reservationId || !newAssigneeId) return null;
    const rows = rowsOf(
      await conn.query(
        `INSERT INTO reservation_attribution_events (
           reservation_id, event_type, previous_user_id, new_user_id,
           operational_assignee_id, allocation_pct, effective_at, reason, explanation, initiated_by_id
         ) VALUES (?, 'OPERATIONAL_REASSIGNMENT', ?, ?, ?, 0.00, CURRENT_TIMESTAMP, ?, ?, ?)
         RETURNING *`,
        [
          reservationId,
          previousAssigneeId ? Number(previousAssigneeId) : null,
          Number(newAssigneeId),
          Number(newAssigneeId),
          reason || 'Operational reassignment',
          'Operational responsibility updated; original financial attribution preserved.',
          actorId ? Number(actorId) : null,
        ]
      )
    );
    return rows[0] || null;
  }

  /**
   * List staff/agents eligible for the Manager+ Financial Overview staff filter.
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
   * Get full attribution state, chronological history, and transfer requests for a reservation.
   */
  static async getReservationAttributionDetails(reservationId, requestingUser) {
    const role = this.assertNotSuperAdmin(requestingUser, 'view reservation attribution');

    const resRows = rowsOf(
      await pool.query(
        `SELECT r.id, r.reservation_code, r.property_id, p.name AS property_name,
                r.source, r.created_by, r.assigned_staff_id, r.accepted_by_user_id, r.agent_id,
                r.status, r.total_amount, r.paid_amount, r.created_at,
                u_cr.name AS created_by_name,
                u_as.name AS assigned_staff_name,
                ag.full_name AS agent_name
         FROM reservations r
         LEFT JOIN properties p ON p.id = r.property_id
         LEFT JOIN users u_cr ON u_cr.id = r.created_by
         LEFT JOIN users u_as ON u_as.id = r.assigned_staff_id
         LEFT JOIN agents ag ON ag.id = r.agent_id
         WHERE r.id = ? LIMIT 1`,
        [reservationId]
      )
    );
    if (!resRows.length) {
      throw new NotFoundError(`Reservation #${reservationId} not found.`);
    }
    const res = resRows[0];

    if (['MANAGER', 'OPERATIONS_MANAGER'].includes(role)) {
      if (!requestingUser.propertyId || Number(res.property_id) !== Number(requestingUser.propertyId)) {
        throw new ForbiddenError('Access denied: Reservation is outside your authorized property scope.');
      }
    }

    const [allocRows, eventRows, reqRows] = await Promise.all([
      pool
        .query(
          `SELECT rfa.*,
                  u_cu.name AS credited_user_name, u_cu.role AS credited_user_role,
                  ag_c.full_name AS credited_agent_name,
                  u_ou.name AS original_credited_user_name,
                  ag_o.full_name AS original_credited_agent_name,
                  u_ap.name AS approved_by_name
           FROM reservation_financial_attributions rfa
           LEFT JOIN users u_cu ON u_cu.id = rfa.credited_user_id
           LEFT JOIN agents ag_c ON ag_c.id = rfa.credited_agent_id
           LEFT JOIN users u_ou ON u_ou.id = rfa.original_credited_user_id
           LEFT JOIN agents ag_o ON ag_o.id = rfa.original_credited_agent_id
           LEFT JOIN users u_ap ON u_ap.id = rfa.approved_by_id
           WHERE rfa.reservation_id = ?
           ORDER BY rfa.is_active DESC, rfa.effective_from DESC, rfa.id DESC`,
          [reservationId]
        )
        .then(rowsOf),
      pool
        .query(
          `SELECT rae.*,
                  u_prev.name AS previous_user_name,
                  ag_prev.full_name AS previous_agent_name,
                  u_new.name AS new_user_name,
                  ag_new.full_name AS new_agent_name,
                  u_op.name AS operational_assignee_name,
                  u_init.name AS initiated_by_name,
                  u_app.name AS approved_by_name
           FROM reservation_attribution_events rae
           LEFT JOIN users u_prev ON u_prev.id = rae.previous_user_id
           LEFT JOIN agents ag_prev ON ag_prev.id = rae.previous_agent_id
           LEFT JOIN users u_new ON u_new.id = rae.new_user_id
           LEFT JOIN agents ag_new ON ag_new.id = rae.new_agent_id
           LEFT JOIN users u_op ON u_op.id = rae.operational_assignee_id
           LEFT JOIN users u_init ON u_init.id = rae.initiated_by_id
           LEFT JOIN users u_app ON u_app.id = rae.approved_by_id
           WHERE rae.reservation_id = ?
           ORDER BY rae.created_at ASC, rae.id ASC`,
          [reservationId]
        )
        .then(rowsOf),
      pool
        .query(
          `SELECT tr.*,
                  u_cur.name AS current_user_name,
                  u_prop.name AS proposed_user_name,
                  u_req.name AS requested_by_name,
                  u_rev.name AS reviewed_by_name
           FROM financial_attribution_transfer_requests tr
           LEFT JOIN users u_cur ON u_cur.id = tr.current_user_id
           LEFT JOIN users u_prop ON u_prop.id = tr.proposed_user_id
           LEFT JOIN users u_req ON u_req.id = tr.requested_by_id
           LEFT JOIN users u_rev ON u_rev.id = tr.reviewed_by_id
           WHERE tr.reservation_id = ?
           ORDER BY tr.created_at DESC`,
          [reservationId]
        )
        .then(rowsOf),
    ]);

    // Staff/Receptionist/Agent can only inspect attribution for reservations they are credited on or assigned to
    if (this.isPersonalOnlyRole(role)) {
      const uid = Number(requestingUser.id);
      const aid = requestingUser.agentId ? Number(requestingUser.agentId) : null;
      const isCredited = allocRows.some(
        (a) => Number(a.credited_user_id) === uid || (aid && Number(a.credited_agent_id) === aid)
      );
      const isAssigned = Number(res.assigned_staff_id) === uid || Number(res.created_by) === uid;
      if (!isCredited && !isAssigned) {
        throw new ForbiddenError('Access denied: You may only view attribution for your own bookings.');
      }
    }

    const activeAttributions = allocRows.filter((a) => a.is_active);
    const primary = activeAttributions[0] || allocRows[0] || null;

    return {
      reservation: {
        id: Number(res.id),
        reservationCode: res.reservation_code,
        propertyId: Number(res.property_id),
        propertyName: res.property_name,
        status: res.status,
        totalAmount: roundMoney(res.total_amount),
        paidAmount: roundMoney(res.paid_amount),
      },
      bookingSource: {
        source: res.source || 'DIRECT',
        createdByUserId: res.created_by ? Number(res.created_by) : null,
        createdByName: res.created_by_name || null,
        originatingAgentId: res.agent_id ? Number(res.agent_id) : null,
        originatingAgentName: res.agent_name || null,
        originalCreditedUserId: primary?.original_credited_user_id ? Number(primary.original_credited_user_id) : null,
        originalCreditedUserName: primary?.original_credited_user_name || null,
        originalCreditedAgentId: primary?.original_credited_agent_id ? Number(primary.original_credited_agent_id) : null,
        originalCreditedAgentName: primary?.original_credited_agent_name || null,
        provenance: primary?.provenance || null,
      },
      operationalAssignment: {
        assignedStaffId: res.assigned_staff_id ? Number(res.assigned_staff_id) : null,
        assignedStaffName: res.assigned_staff_name || 'Unassigned',
      },
      currentFinancialAttribution: activeAttributions,
      attributionEvents: eventRows,
      transferRequests: this.isPersonalOnlyRole(role) ? [] : reqRows,
    };
  }

  /**
   * Request a controlled financial-credit transfer, correction, or explicit split allocation.
   */
  static async requestAttributionTransfer(reservationId, payload = {}, requestingUser, req = null) {
    const role = this.assertNotSuperAdmin(requestingUser, 'request financial attribution transfer');
    if (!TRANSFER_ACTION_ROLES.includes(role)) {
      throw new ForbiddenError('Access denied: Only authorised managers or administrators can request financial-credit transfers.');
    }

    const {
      requestType = 'TRANSFER',
      proposedUserId = null,
      proposedAgentId = null,
      proposedAllocations = null,
      reason,
      supportingExplanation = null,
      effectiveAt = null,
    } = payload;

    const cleanType = String(requestType).toUpperCase();
    if (!['TRANSFER', 'CORRECTION', 'SPLIT_ALLOCATION'].includes(cleanType)) {
      throw new ValidationError('Invalid requestType. Must be TRANSFER, CORRECTION, or SPLIT_ALLOCATION.');
    }
    if (!reason || String(reason).trim().length < 5) {
      throw new ValidationError('A clear transfer reason (at least 5 characters) is required.');
    }

    const resRows = rowsOf(await pool.query('SELECT * FROM reservations WHERE id = ? LIMIT 1', [reservationId]));
    if (!resRows.length) throw new NotFoundError(`Reservation #${reservationId} not found.`);
    const res = resRows[0];

    if (['MANAGER', 'OPERATIONS_MANAGER'].includes(role)) {
      if (!requestingUser.propertyId || Number(res.property_id) !== Number(requestingUser.propertyId)) {
        throw new ForbiddenError('Access denied: Reservation is outside your assigned property.');
      }
    }

    let validatedAllocations = null;
    let resolvedProposedUserId = proposedUserId ? Number(proposedUserId) : null;
    let resolvedProposedAgentId = proposedAgentId ? Number(proposedAgentId) : null;

    if (cleanType === 'SPLIT_ALLOCATION') {
      if (!Array.isArray(proposedAllocations) || proposedAllocations.length < 2) {
        throw new ValidationError('SPLIT_ALLOCATION requires at least 2 employee/agent allocations.');
      }
      const seenKeys = new Set();
      let sumPct = 0;
      validatedAllocations = [];
      for (const item of proposedAllocations) {
        const uid = item.userId ? Number(item.userId) : null;
        const aid = item.agentId ? Number(item.agentId) : null;
        const pct = roundMoney(item.allocationPct);
        if ((!uid && !aid) || pct <= 0 || pct > 100) {
          throw new ValidationError('Each split allocation requires a valid userId/agentId and percentage between 0.01 and 100.');
        }
        const key = `${uid || 0}:${aid || 0}`;
        if (seenKeys.has(key)) {
          throw new ValidationError('Duplicate employee/agent in split allocation.');
        }
        seenKeys.add(key);
        if (uid) {
          await this.resolveAuthorizedTargetUser(requestingUser, uid, res.property_id);
        }
        sumPct = roundMoney(sumPct + pct);
        validatedAllocations.push({ userId: uid, agentId: aid, allocationPct: pct });
      }
      if (Math.abs(sumPct - 100) > 0.01) {
        throw new ValidationError(`Split allocations must total exactly 100% (currently ${sumPct}%).`);
      }
    } else {
      if (!resolvedProposedUserId && !resolvedProposedAgentId) {
        throw new ValidationError('proposedUserId or proposedAgentId is required.');
      }
      if (resolvedProposedUserId) {
        const t = await this.resolveAuthorizedTargetUser(requestingUser, resolvedProposedUserId, res.property_id);
        if (!resolvedProposedAgentId && t.agent_id) {
          resolvedProposedAgentId = Number(t.agent_id);
        }
      }
    }

    const activeRows = rowsOf(
      await pool.query(
        'SELECT credited_user_id, credited_agent_id FROM reservation_financial_attributions WHERE reservation_id = ? AND is_active = TRUE LIMIT 1',
        [reservationId]
      )
    );
    const current = activeRows[0] || {};
    const effTs = effectiveAt ? new Date(effectiveAt).toISOString() : new Date().toISOString();
    const requestCode = `ATTR-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

    const created = rowsOf(
      await pool.query(
        `INSERT INTO financial_attribution_transfer_requests (
           request_code, reservation_id, request_type,
           current_user_id, current_agent_id,
           proposed_user_id, proposed_agent_id, proposed_allocations,
           allocation_pct, effective_at, reason, supporting_explanation,
           status, requested_by_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)
         RETURNING *`,
        [
          requestCode,
          reservationId,
          cleanType,
          current.credited_user_id || null,
          current.credited_agent_id || null,
          resolvedProposedUserId,
          resolvedProposedAgentId,
          validatedAllocations ? JSON.stringify(validatedAllocations) : null,
          100.0,
          effTs,
          String(reason).trim(),
          supportingExplanation ? String(supportingExplanation).trim() : null,
          Number(requestingUser.id),
        ]
      )
    )[0];

    await pool.query(
      `INSERT INTO reservation_attribution_events (
         reservation_id, event_type, previous_user_id, previous_agent_id,
         new_user_id, new_agent_id, allocation_pct, effective_at,
         reason, explanation, initiated_by_id, audit_reference, metadata
       ) VALUES (?, 'TRANSFER_REQUESTED', ?, ?, ?, ?, 100.00, ?, ?, ?, ?, ?, ?)`,
      [
        reservationId,
        current.credited_user_id || null,
        current.credited_agent_id || null,
        resolvedProposedUserId,
        resolvedProposedAgentId,
        effTs,
        String(reason).trim(),
        supportingExplanation || null,
        Number(requestingUser.id),
        requestCode,
        validatedAllocations ? JSON.stringify({ splitAllocations: validatedAllocations }) : null,
      ]
    );

    await AuditService.record({
      req,
      actorId: requestingUser.id,
      actorEmail: requestingUser.email,
      actorRole: role,
      action: 'ATTRIBUTION_TRANSFER_REQUESTED',
      entityType: 'financial_attribution_transfer_request',
      entityId: String(created.id),
      newValues: { requestCode, reservationId, requestType: cleanType, proposedUserId: resolvedProposedUserId },
    }).catch(() => {});

    await NotificationsService.notifyRole('ADMIN', {
      type: 'ATTRIBUTION_TRANSFER_REQUESTED',
      title: 'Financial Attribution Transfer Requested',
      message: `${requestingUser.name} requested ${cleanType} (${requestCode}) on reservation #${reservationId}.`,
      entityType: 'reservation',
      entityId: reservationId,
    }).catch(() => {});

    return created;
  }

  /**
   * Approve or reject a pending financial-credit transfer request (Separation of Duties enforced).
   */
  static async reviewAttributionTransfer(requestId, { decision, reviewNotes = null } = {}, reviewingUser, req = null) {
    const role = this.assertNotSuperAdmin(reviewingUser, 'review financial attribution transfer');
    if (!TRANSFER_ACTION_ROLES.includes(role)) {
      throw new ForbiddenError('Access denied: Only authorised managers or administrators can approve or reject financial transfers.');
    }

    const cleanDecision = String(decision || '').toUpperCase();
    if (!['APPROVED', 'REJECTED'].includes(cleanDecision)) {
      throw new ValidationError('decision must be APPROVED or REJECTED.');
    }

    return pool.withTransaction(async (conn) => {
      const reqRows = rowsOf(
        await conn.query('SELECT * FROM financial_attribution_transfer_requests WHERE id = ? FOR UPDATE', [requestId])
      );
      if (!reqRows.length) {
        throw new NotFoundError(`Attribution transfer request #${requestId} not found.`);
      }
      const reqRow = reqRows[0];
      if (reqRow.status !== 'PENDING') {
        throw new ConflictError(`Transfer request ${reqRow.request_code} is already ${reqRow.status}.`);
      }

      if (Number(reqRow.requested_by_id) === Number(reviewingUser.id)) {
        throw new ForbiddenError('Separation of duties violation: Requester cannot approve or reject their own financial-credit transfer.');
      }

      const resRows = rowsOf(await conn.query('SELECT * FROM reservations WHERE id = ? LIMIT 1', [reqRow.reservation_id]));
      const res = resRows[0];
      if (['MANAGER', 'OPERATIONS_MANAGER'].includes(role)) {
        if (!reviewingUser.propertyId || !res || Number(res.property_id) !== Number(reviewingUser.propertyId)) {
          throw new ForbiddenError('Access denied: Transfer request is outside your assigned property.');
        }
      }

      const updatedReq = rowsOf(
        await conn.query(
          `UPDATE financial_attribution_transfer_requests
           SET status = ?, reviewed_by_id = ?, reviewed_at = CURRENT_TIMESTAMP, review_notes = ?
           WHERE id = ? RETURNING *`,
          [cleanDecision, Number(reviewingUser.id), reviewNotes || null, reqRow.id]
        )
      )[0];

      if (cleanDecision === 'REJECTED') {
        await conn.query(
          `INSERT INTO reservation_attribution_events (
             reservation_id, event_type, previous_user_id, previous_agent_id,
             new_user_id, new_agent_id, allocation_pct, effective_at,
             reason, explanation, initiated_by_id, approved_by_id, approved_at, audit_reference
           ) VALUES (?, 'TRANSFER_REJECTED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?)`,
          [
            reqRow.reservation_id,
            reqRow.current_user_id,
            reqRow.current_agent_id,
            reqRow.proposed_user_id,
            reqRow.proposed_agent_id,
            reqRow.allocation_pct,
            reqRow.effective_at,
            reqRow.reason,
            reviewNotes || 'Transfer request rejected; original attribution unchanged.',
            reqRow.requested_by_id,
            Number(reviewingUser.id),
            reqRow.request_code,
          ]
        );
      } else {
        // Preserve original attribution metadata from earliest row
        const prevRows = rowsOf(
          await conn.query(
            `SELECT * FROM reservation_financial_attributions
             WHERE reservation_id = ? ORDER BY created_at ASC, id ASC LIMIT 1`,
            [reqRow.reservation_id]
          )
        );
        const orig = prevRows[0] || {};
        const effTs = new Date(reqRow.effective_at).toISOString();

        // Close currently active allocation rows at effective_at (preserving historical periods)
        await conn.query(
          `UPDATE reservation_financial_attributions
           SET is_active = FALSE, effective_to = COALESCE(effective_to, ?)
           WHERE reservation_id = ? AND is_active = TRUE`,
          [effTs, reqRow.reservation_id]
        );

        const splits = Array.isArray(reqRow.proposed_allocations)
          ? reqRow.proposed_allocations
          : reqRow.proposed_allocations
          ? JSON.parse(reqRow.proposed_allocations)
          : null;

        if (reqRow.request_type === 'SPLIT_ALLOCATION' && Array.isArray(splits) && splits.length > 0) {
          for (const s of splits) {
            await conn.query(
              `INSERT INTO reservation_financial_attributions (
                 reservation_id, original_source, original_credited_user_id, original_credited_agent_id,
                 credited_user_id, credited_agent_id, attribution_status, attribution_type,
                 allocation_pct, effective_from, is_active, provenance, notes,
                 created_by_id, approved_by_id, approved_at
               ) VALUES (?, ?, ?, ?, ?, ?, 'SPLIT_ALLOCATED', 'SPLIT_ALLOCATION', ?, ?, TRUE, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
              [
                reqRow.reservation_id,
                orig.original_source || res?.source || 'DIRECT',
                orig.original_credited_user_id || null,
                orig.original_credited_agent_id || null,
                s.userId ? Number(s.userId) : null,
                s.agentId ? Number(s.agentId) : null,
                Number(s.allocationPct),
                effTs,
                reqRow.request_code,
                reqRow.reason,
                reqRow.requested_by_id,
                Number(reviewingUser.id),
              ]
            );
          }
          await conn.query(
            `INSERT INTO reservation_attribution_events (
               reservation_id, event_type, previous_user_id, previous_agent_id,
               allocation_pct, effective_at, reason, explanation,
               initiated_by_id, approved_by_id, approved_at, audit_reference, metadata
             ) VALUES (?, 'SPLIT_ALLOCATION_APPROVED', ?, ?, 100.00, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?, ?)`,
            [
              reqRow.reservation_id,
              reqRow.current_user_id,
              reqRow.current_agent_id,
              effTs,
              reqRow.reason,
              reviewNotes || reqRow.supporting_explanation || 'Approved split allocation.',
              reqRow.requested_by_id,
              Number(reviewingUser.id),
              reqRow.request_code,
              JSON.stringify({ splitAllocations: splits }),
            ]
          );
        } else {
          const attrType = reqRow.request_type === 'CORRECTION' ? 'CORRECTION_APPROVED' : 'TRANSFER_APPROVED';
          const evtType = reqRow.request_type === 'CORRECTION' ? 'CORRECTION_APPROVED' : 'TRANSFER_APPROVED';
          await conn.query(
            `INSERT INTO reservation_financial_attributions (
               reservation_id, original_source, original_credited_user_id, original_credited_agent_id,
               credited_user_id, credited_agent_id, attribution_status, attribution_type,
               allocation_pct, effective_from, is_active, provenance, notes,
               created_by_id, approved_by_id, approved_at
             ) VALUES (?, ?, ?, ?, ?, ?, 'ATTRIBUTED', ?, 100.00, ?, TRUE, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
            [
              reqRow.reservation_id,
              orig.original_source || res?.source || 'DIRECT',
              orig.original_credited_user_id || null,
              orig.original_credited_agent_id || null,
              reqRow.proposed_user_id || null,
              reqRow.proposed_agent_id || null,
              attrType,
              effTs,
              reqRow.request_code,
              reqRow.reason,
              reqRow.requested_by_id,
              Number(reviewingUser.id),
            ]
          );
          await conn.query(
            `INSERT INTO reservation_attribution_events (
               reservation_id, event_type, previous_user_id, previous_agent_id,
               new_user_id, new_agent_id, allocation_pct, effective_at,
               reason, explanation, initiated_by_id, approved_by_id, approved_at, audit_reference
             ) VALUES (?, ?, ?, ?, ?, ?, 100.00, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?)`,
            [
              reqRow.reservation_id,
              evtType,
              reqRow.current_user_id,
              reqRow.current_agent_id,
              reqRow.proposed_user_id,
              reqRow.proposed_agent_id,
              effTs,
              reqRow.reason,
              reviewNotes || reqRow.supporting_explanation || 'Approved attribution transfer.',
              reqRow.requested_by_id,
              Number(reviewingUser.id),
              reqRow.request_code,
            ]
          );
        }
      }

      await AuditService.record({
        req,
        actorId: reviewingUser.id,
        actorEmail: reviewingUser.email,
        actorRole: role,
        action: `ATTRIBUTION_TRANSFER_${cleanDecision}`,
        entityType: 'financial_attribution_transfer_request',
        entityId: String(reqRow.id),
        newValues: { requestCode: reqRow.request_code, decision: cleanDecision, reviewNotes },
      }).catch(() => {});

      return updatedReq;
    });
  }

  /**
   * List transfer requests for management review.
   */
  static async listTransferRequests(requestingUser, { status = 'ALL', propertyId = null } = {}) {
    const role = this.assertNotSuperAdmin(requestingUser, 'list attribution transfer requests');
    if (!this.isManagementFinanceRole(role)) {
      throw new ForbiddenError('Access denied: Only management can view attribution transfer requests.');
    }

    let propId = propertyId && propertyId !== 'all' ? Number(propertyId) : null;
    if (['MANAGER', 'OPERATIONS_MANAGER'].includes(role)) {
      if (!requestingUser.propertyId) throw new ForbiddenError('Access denied: Property not assigned.');
      propId = Number(requestingUser.propertyId);
    }

    let sql = `
      SELECT tr.*,
             r.reservation_code, r.property_id, p.name AS property_name,
             u_cur.name AS current_user_name,
             u_prop.name AS proposed_user_name,
             u_req.name AS requested_by_name,
             u_rev.name AS reviewed_by_name
      FROM financial_attribution_transfer_requests tr
      JOIN reservations r ON r.id = tr.reservation_id
      LEFT JOIN properties p ON p.id = r.property_id
      LEFT JOIN users u_cur ON u_cur.id = tr.current_user_id
      LEFT JOIN users u_prop ON u_prop.id = tr.proposed_user_id
      LEFT JOIN users u_req ON u_req.id = tr.requested_by_id
      LEFT JOIN users u_rev ON u_rev.id = tr.reviewed_by_id
      WHERE 1=1
    `;
    const params = [];
    if (propId) {
      sql += ' AND r.property_id = ?';
      params.push(propId);
    }
    if (status && status !== 'ALL') {
      sql += ' AND tr.status = ?';
      params.push(String(status).toUpperCase());
    }
    sql += ' ORDER BY tr.created_at DESC LIMIT 100';
    return rowsOf(await pool.query(sql, params));
  }

  /**
   * List unattributed historical reservations for authorized review.
   */
  static async listUnattributedReservations(requestingUser, { propertyId = null } = {}) {
    const role = this.assertNotSuperAdmin(requestingUser, 'list unattributed bookings');
    if (!this.isManagementFinanceRole(role)) {
      throw new ForbiddenError('Access denied: Only management can review unattributed bookings.');
    }

    let propId = propertyId && propertyId !== 'all' ? Number(propertyId) : null;
    if (['MANAGER', 'OPERATIONS_MANAGER'].includes(role)) {
      if (!requestingUser.propertyId) throw new ForbiddenError('Access denied: Property not assigned.');
      propId = Number(requestingUser.propertyId);
    }

    let sql = `
      SELECT r.id, r.reservation_code, r.property_id, p.name AS property_name,
             r.tenant_name, r.source, r.assigned_staff_id, u_as.name AS assigned_staff_name,
             r.check_in_date, r.status, r.total_amount, r.paid_amount,
             rfa.provenance, rfa.notes
      FROM reservation_financial_attributions rfa
      JOIN reservations r ON r.id = rfa.reservation_id
      LEFT JOIN properties p ON p.id = r.property_id
      LEFT JOIN users u_as ON u_as.id = r.assigned_staff_id
      WHERE rfa.is_active = TRUE AND rfa.attribution_status = 'UNATTRIBUTED'
    `;
    const params = [];
    if (propId) {
      sql += ' AND r.property_id = ?';
      params.push(propId);
    }
    sql += ' ORDER BY r.check_in_date DESC, r.id DESC LIMIT 100';
    return rowsOf(await pool.query(sql, params));
  }

  /**
   * Compute attributable financial metrics for a single user over [fromDate, toDate]
   * strictly from persistent reservation_financial_attributions & effective dates.
   */
  static async getUserContribution({ targetUser, propertyId = null, fromDate = null, toDate = null }) {
    const userId = Number(targetUser.id);
    const agentId =
      targetUser.agent_id != null
        ? Number(targetUser.agent_id)
        : targetUser.agentId != null
        ? Number(targetUser.agentId)
        : null;
    const propId = propertyId && propertyId !== 'all' ? Number(propertyId) : null;

    const ownerMatchSql = agentId
      ? `(rfa.credited_user_id = ? OR rfa.credited_agent_id = ?)`
      : `rfa.credited_user_id = ?`;
    const ownerParams = agentId ? [userId, agentId] : [userId];

    // Effective timestamp for reservation-level KPIs: end of selected period (or NOW())
    const asOfExpr = toDate ? `(DATE(?) + INTERVAL '1 day' - INTERVAL '1 second')` : `CURRENT_TIMESTAMP`;
    const asOfParams = toDate ? [toDate] : [];

    // 1. Payments & Refunds: each transaction uses the attribution effective at its paid_at/created_at timestamp
    let paySql = `
      SELECT
        COALESCE(SUM(CASE WHEN pt.parent_transaction_id IS NULL AND pt.amount > 0 AND pt.status IN ('SUCCESS', 'COMPLETED', 'PARTIALLY_REFUNDED', 'REFUNDED') THEN pt.amount * (rfa.allocation_pct / 100.0) ELSE 0 END), 0) AS gross_collected,
        COALESCE(SUM(CASE WHEN pt.parent_transaction_id IS NULL THEN COALESCE(pt.refund_amount, 0) * (rfa.allocation_pct / 100.0) ELSE 0 END), 0) AS total_refunded,
        COALESCE(SUM(CASE WHEN pt.parent_transaction_id IS NULL AND pt.amount > 0 AND pt.status = 'PENDING' THEN pt.amount * (rfa.allocation_pct / 100.0) ELSE 0 END), 0) AS pending_payments,
        COUNT(CASE WHEN pt.parent_transaction_id IS NULL AND pt.amount > 0 AND pt.status IN ('SUCCESS', 'COMPLETED', 'PARTIALLY_REFUNDED', 'REFUNDED') THEN 1 END)::int AS successful_payment_count
      FROM payment_transactions pt
      JOIN reservations r ON r.id = pt.reservation_id
      JOIN reservation_financial_attributions rfa
        ON rfa.reservation_id = r.id
       AND rfa.effective_from <= COALESCE(pt.paid_at, pt.created_at)
       AND (rfa.effective_to IS NULL OR COALESCE(pt.paid_at, pt.created_at) < rfa.effective_to)
      WHERE ${ownerMatchSql}
    `;
    const payParams = [...ownerParams];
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

    // 2. Reservations & Booking Value (effective as of period end)
    let resSql = `
      SELECT
        COUNT(r.id)::int AS total_bookings,
        COUNT(CASE WHEN r.status IN ('CONFIRMED', 'CHECKED_IN', 'CHECKED_OUT', 'COMPLETED') THEN 1 END)::int AS successful_bookings,
        COUNT(CASE WHEN r.status IN ('CHECKED_OUT', 'COMPLETED') THEN 1 END)::int AS completed_stays,
        COUNT(CASE WHEN r.status = 'CANCELLED' THEN 1 END)::int AS cancelled_bookings,
        COALESCE(SUM(CASE WHEN r.status NOT IN ('CANCELLED') THEN r.total_amount * (rfa.allocation_pct / 100.0) ELSE 0 END), 0) AS booked_value,
        COALESCE(SUM(CASE WHEN r.status NOT IN ('CANCELLED') THEN r.paid_amount * (rfa.allocation_pct / 100.0) ELSE 0 END), 0) AS paid_on_bookings,
        COALESCE(SUM(CASE WHEN r.status = 'CANCELLED' THEN r.total_amount * (rfa.allocation_pct / 100.0) ELSE 0 END), 0) AS cancelled_value
      FROM reservations r
      JOIN reservation_financial_attributions rfa
        ON rfa.reservation_id = r.id
       AND rfa.effective_from <= ${asOfExpr}
       AND (rfa.effective_to IS NULL OR ${asOfExpr} < rfa.effective_to)
      WHERE ${ownerMatchSql}
    `;
    const resParams = [...asOfParams, ...asOfParams, ...ownerParams];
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
        COALESCE(SUM(CASE WHEN pt.parent_transaction_id IS NULL AND pt.amount > 0 AND pt.status IN ('SUCCESS', 'COMPLETED', 'PARTIALLY_REFUNDED', 'REFUNDED') THEN pt.amount * (rfa.allocation_pct / 100.0) ELSE 0 END), 0) AS gross_collected,
        COALESCE(SUM(CASE WHEN pt.parent_transaction_id IS NULL THEN COALESCE(pt.refund_amount, 0) * (rfa.allocation_pct / 100.0) ELSE 0 END), 0) AS total_refunded
      FROM payment_transactions pt
      JOIN reservations r ON r.id = pt.reservation_id
      JOIN reservation_financial_attributions rfa
        ON rfa.reservation_id = r.id
       AND rfa.effective_from <= COALESCE(pt.paid_at, pt.created_at)
       AND (rfa.effective_to IS NULL OR COALESCE(pt.paid_at, pt.created_at) < rfa.effective_to)
      WHERE ${ownerMatchSql}
    `;
    const mPayParams = [...ownerParams];
    if (propId) { mPaySql += ' AND r.property_id = ?'; mPayParams.push(propId); }
    if (fromDate) { mPaySql += ' AND DATE(COALESCE(pt.paid_at, pt.created_at)) >= ?'; mPayParams.push(fromDate); }
    if (toDate) { mPaySql += ' AND DATE(COALESCE(pt.paid_at, pt.created_at)) <= ?'; mPayParams.push(toDate); }
    mPaySql += ` GROUP BY ${payBucketExpr} ORDER BY bucket ASC`;

    let mResSql = `
      SELECT
        ${resBucketExpr} AS bucket,
        COALESCE(SUM(CASE WHEN r.status NOT IN ('CANCELLED') THEN r.total_amount * (rfa.allocation_pct / 100.0) ELSE 0 END), 0) AS booked_value
      FROM reservations r
      JOIN reservation_financial_attributions rfa
        ON rfa.reservation_id = r.id
       AND rfa.effective_from <= ${asOfExpr}
       AND (rfa.effective_to IS NULL OR ${asOfExpr} < rfa.effective_to)
      WHERE ${ownerMatchSql}
    `;
    const mResParams = [...asOfParams, ...asOfParams, ...ownerParams];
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
        r.paid_amount,
        rfa.allocation_pct,
        rfa.attribution_type,
        rfa.original_source
      FROM reservations r
      JOIN reservation_financial_attributions rfa
        ON rfa.reservation_id = r.id
       AND rfa.effective_from <= ${asOfExpr}
       AND (rfa.effective_to IS NULL OR ${asOfExpr} < rfa.effective_to)
      LEFT JOIN properties p ON p.id = r.property_id
      WHERE ${ownerMatchSql}
    `;
    const listParams = [...asOfParams, ...asOfParams, ...ownerParams];
    if (propId) { listSql += ' AND r.property_id = ?'; listParams.push(propId); }
    if (fromDate) { listSql += ' AND r.check_in_date >= ?'; listParams.push(fromDate); }
    if (toDate) { listSql += ' AND r.check_in_date <= ?'; listParams.push(toDate); }
    listSql += ' ORDER BY r.check_in_date DESC, r.id DESC LIMIT 50';

    // 5. Attribution transfers affecting this user in the period
    let xferSql = `
      SELECT rae.id, rae.reservation_id, rae.event_type, rae.effective_at, rae.reason, rae.audit_reference
      FROM reservation_attribution_events rae
      WHERE rae.event_type IN ('TRANSFER_APPROVED', 'CORRECTION_APPROVED', 'SPLIT_ALLOCATION_APPROVED')
        AND (rae.previous_user_id = ? OR rae.new_user_id = ?)
    `;
    const xferParams = [userId, userId];
    if (fromDate) { xferSql += ' AND DATE(rae.effective_at) >= ?'; xferParams.push(fromDate); }
    if (toDate) { xferSql += ' AND DATE(rae.effective_at) <= ?'; xferParams.push(toDate); }
    xferSql += ' ORDER BY rae.effective_at DESC LIMIT 20';

    const [payRows, resRows, mPayRows, mResRows, listRows, xferRows] = await Promise.all([
      pool.query(paySql, payParams).then(rowsOf),
      pool.query(resSql, resParams).then(rowsOf),
      pool.query(mPaySql, mPayParams).then(rowsOf),
      pool.query(mResSql, mResParams).then(rowsOf),
      pool.query(listSql, listParams).then(rowsOf),
      pool.query(xferSql, xferParams).then(rowsOf),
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
      const pct = Number(row.allocation_pct || 100) / 100;
      const total = roundMoney(Number(row.total_amount || 0) * pct);
      const paid = roundMoney(Number(row.paid_amount || 0) * pct);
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
        allocationPct: Number(row.allocation_pct || 100),
        attributionType: row.attribution_type,
        originalSource: row.original_source,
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
        transfersAffectingPeriodCount: xferRows.length,
      },
      attributionTransfersAffectingPeriod: xferRows,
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
      FROM reservation_financial_attributions rfa
      JOIN reservations r ON r.id = rfa.reservation_id
      WHERE rfa.is_active = TRUE AND rfa.attribution_status = 'UNATTRIBUTED'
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
