const pool = require('../../db/pool');
const AuditService = require('../../core/audit/audit.service');
const NotificationsService = require('../notifications/notifications.service');
const FinancialAttributionService = require('./financialAttribution.service');
const {
  ForbiddenError,
  NotFoundError,
  ValidationError,
  ConflictError,
} = require('../../core/errors/apiError');

const VIEW_ROLES = ['OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];
const ACTION_ROLES = ['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];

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

class HistoricalAttributionReviewService {
  static enforceViewAccess(user) {
    const role = FinancialAttributionService.assertNotSuperAdmin(user, 'view historical attribution review');
    if (!VIEW_ROLES.includes(role)) {
      throw new ForbiddenError('Access denied: Only authorised management and oversight roles may access historical attribution reviews.');
    }
    return role;
  }

  static enforceActionAccess(user) {
    const role = FinancialAttributionService.assertNotSuperAdmin(user, 'modify historical attribution review');
    if (!ACTION_ROLES.includes(role)) {
      throw new ForbiddenError('Access denied: Role is read-only or not authorised to investigate or approve attribution corrections.');
    }
    return role;
  }

  static enforcePropertyScope(user, role, propertyId) {
    if (['MANAGER', 'OPERATIONS_MANAGER'].includes(role)) {
      if (!user.propertyId) {
        throw new ForbiddenError('Access denied: Manager has no assigned property.');
      }
      if (propertyId != null && Number(propertyId) !== Number(user.propertyId)) {
        throw new ForbiddenError('Access denied: Reservation is outside your authorized property scope.');
      }
    }
  }

  /**
   * Ensure all active UNATTRIBUTED reservations exist in historical_attribution_reviews.
   */
  static async syncQueue(conn = pool) {
    await conn.query(
      `INSERT INTO historical_attribution_reviews (review_code, reservation_id, review_status)
       SELECT 'REV-' || LPAD(r.id::text, 5, '0'), r.id, 'UNREVIEWED'
       FROM reservation_financial_attributions rfa
       JOIN reservations r ON r.id = rfa.reservation_id
       WHERE rfa.is_active = TRUE AND rfa.attribution_status = 'UNATTRIBUTED'
       ON CONFLICT (reservation_id) DO NOTHING`
    );
  }

  /**
   * Dashboard summary + filtered list of historical unattributed / reviewed bookings.
   */
  static async getReviewDashboard(requestingUser, filters = {}) {
    const role = this.enforceViewAccess(requestingUser);
    await this.syncQueue();

    let scopedPropertyId = filters.propertyId && filters.propertyId !== 'all' ? Number(filters.propertyId) : null;
    if (['MANAGER', 'OPERATIONS_MANAGER'].includes(role)) {
      this.enforcePropertyScope(requestingUser, role, scopedPropertyId);
      scopedPropertyId = Number(requestingUser.propertyId);
    }

    let sql = `
      SELECT
        har.*,
        r.reservation_code,
        r.property_id,
        p.name AS property_name,
        r.source AS booking_source,
        r.check_in_date,
        r.total_amount,
        r.paid_amount,
        r.status AS reservation_status,
        r.created_at AS booking_created_at,
        rfa.attribution_status,
        rfa.provenance,
        u_inv.name AS investigator_name,
        u_prop.name AS proposed_user_name,
        u_app.name AS approver_name,
        u_as.name AS assigned_staff_name
      FROM historical_attribution_reviews har
      JOIN reservations r ON r.id = har.reservation_id
      LEFT JOIN properties p ON p.id = r.property_id
      LEFT JOIN reservation_financial_attributions rfa ON rfa.reservation_id = r.id AND rfa.is_active = TRUE
      LEFT JOIN users u_inv ON u_inv.id = har.investigator_id
      LEFT JOIN users u_prop ON u_prop.id = har.proposed_user_id
      LEFT JOIN users u_app ON u_app.id = har.approver_id
      LEFT JOIN users u_as ON u_as.id = r.assigned_staff_id
      WHERE 1=1
    `;
    const params = [];

    if (scopedPropertyId) {
      sql += ' AND r.property_id = ?';
      params.push(scopedPropertyId);
    }
    if (filters.fromDate) {
      sql += ' AND DATE(r.created_at) >= ?';
      params.push(filters.fromDate);
    }
    if (filters.toDate) {
      sql += ' AND DATE(r.created_at) <= ?';
      params.push(filters.toDate);
    }
    if (filters.bookingRef) {
      sql += ' AND UPPER(r.reservation_code) LIKE ?';
      params.push(`%${String(filters.bookingRef).trim().toUpperCase()}%`);
    }
    if (filters.source && filters.source !== 'ALL') {
      sql += ' AND UPPER(COALESCE(r.source, \'DIRECT\')) = ?';
      params.push(String(filters.source).toUpperCase());
    }
    if (filters.reviewStatus && filters.reviewStatus !== 'ALL') {
      sql += ' AND har.review_status = ?';
      params.push(String(filters.reviewStatus).toUpperCase());
    }
    if (filters.proposedUserId) {
      sql += ' AND har.proposed_user_id = ?';
      params.push(Number(filters.proposedUserId));
    }

    sql += ' ORDER BY har.updated_at DESC, r.id DESC LIMIT 200';
    const rows = rowsOf(await pool.query(sql, params));

    const counts = {
      totalRecords: rows.length,
      totalUnattributed: rows.filter((x) => x.attribution_status === 'UNATTRIBUTED').length,
      unreviewed: rows.filter((x) => x.review_status === 'UNREVIEWED').length,
      underReview: rows.filter((x) => x.review_status === 'UNDER_REVIEW').length,
      submittedForApproval: rows.filter((x) => x.review_status === 'SUBMITTED_FOR_APPROVAL').length,
      approved: rows.filter((x) => x.review_status === 'APPROVED').length,
      rejected: rows.filter((x) => x.review_status === 'REJECTED').length,
      returnedForMoreEvidence: rows.filter((x) => x.review_status === 'RETURNED_FOR_MORE_EVIDENCE').length,
      closedUnattributed: rows.filter((x) => x.review_status === 'CLOSED_UNATTRIBUTED').length,
      outstandingReviews: rows.filter((x) =>
        ['UNREVIEWED', 'UNDER_REVIEW', 'SUBMITTED_FOR_APPROVAL', 'RETURNED_FOR_MORE_EVIDENCE'].includes(x.review_status)
      ).length,
    };

    return {
      summary: counts,
      reviews: rows.map((row) => ({
        ...row,
        total_amount: roundMoney(row.total_amount),
        paid_amount: roundMoney(row.paid_amount),
      })),
    };
  }

  /**
   * Retrieve structured, privacy-safe evidence for an unattributed/reviewed booking.
   */
  static async getReviewEvidence(reservationId, requestingUser) {
    const role = this.enforceViewAccess(requestingUser);
    await this.syncQueue();

    const resRows = rowsOf(
      await pool.query(
        `SELECT r.id, r.reservation_code, r.property_id, p.name AS property_name,
                r.source, r.created_by, r.assigned_staff_id, r.accepted_by_user_id, r.agent_id,
                r.check_in_date, r.check_out_date, r.status, r.payment_status,
                r.total_amount, r.paid_amount, r.created_at,
                u_cr.name AS created_by_name, u_cr.role AS created_by_role,
                e_cr.id AS created_by_employee_id, e_cr.employee_code AS created_by_employee_code,
                u_as.name AS assigned_staff_name, u_as.role AS assigned_staff_role,
                ag.name AS agent_name
         FROM reservations r
         LEFT JOIN properties p ON p.id = r.property_id
         LEFT JOIN users u_cr ON u_cr.id = r.created_by
         LEFT JOIN employees e_cr ON e_cr.user_id = r.created_by
         LEFT JOIN users u_as ON u_as.id = r.assigned_staff_id
         LEFT JOIN agents ag ON ag.id = r.agent_id
         WHERE r.id = ? LIMIT 1`,
        [reservationId]
      )
    );
    if (!resRows.length) {
      throw new NotFoundError(`Reservation #${reservationId} not found.`);
    }
    const r = resRows[0];
    this.enforcePropertyScope(requestingUser, role, r.property_id);

    const [reviewRows, reviewEvents, staffAssignRows, payRows, attrRows, attrEvents, auditRows, jeRows] = await Promise.all([
      pool.query(
        `SELECT har.*, u_inv.name AS investigator_name, u_prop.name AS proposed_user_name, u_app.name AS approver_name
         FROM historical_attribution_reviews har
         LEFT JOIN users u_inv ON u_inv.id = har.investigator_id
         LEFT JOIN users u_prop ON u_prop.id = har.proposed_user_id
         LEFT JOIN users u_app ON u_app.id = har.approver_id
         WHERE har.reservation_id = ? LIMIT 1`,
        [reservationId]
      ).then(rowsOf),
      pool.query(
        `SELECT hare.*, u.name AS actor_name, u.role AS actor_role
         FROM historical_attribution_review_events hare
         LEFT JOIN users u ON u.id = hare.actor_id
         WHERE hare.reservation_id = ?
         ORDER BY hare.created_at ASC, hare.id ASC`,
        [reservationId]
      ).then(rowsOf),
      pool.query(
        `SELECT rsa.id, rsa.assigned_receptionist_id, u_r.name AS assignee_name,
                rsa.assigned_by_id, u_b.name AS assigned_by_name,
                rsa.assignment_type, rsa.service_status, rsa.is_active, rsa.claimed_at, rsa.ended_at
         FROM reservation_staff_assignments rsa
         LEFT JOIN users u_r ON u_r.id = rsa.assigned_receptionist_id
         LEFT JOIN users u_b ON u_b.id = rsa.assigned_by_id
         WHERE rsa.reservation_id = ?
         ORDER BY rsa.claimed_at ASC`,
        [reservationId]
      ).then(rowsOf),
      pool.query(
        `SELECT id, transaction_reference, payment_method, amount, currency, status, paid_at, created_at, refund_amount, refunded_at
         FROM payment_transactions
         WHERE reservation_id = ?
         ORDER BY created_at ASC`,
        [reservationId]
      ).then(rowsOf),
      pool.query(
        `SELECT rfa.*, u_cu.name AS credited_user_name, ag_c.name AS credited_agent_name
         FROM reservation_financial_attributions rfa
         LEFT JOIN users u_cu ON u_cu.id = rfa.credited_user_id
         LEFT JOIN agents ag_c ON ag_c.id = rfa.credited_agent_id
         WHERE rfa.reservation_id = ?
         ORDER BY rfa.is_active DESC, rfa.created_at DESC`,
        [reservationId]
      ).then(rowsOf),
      pool.query(
        `SELECT rae.*, u_new.name AS new_user_name, u_init.name AS initiated_by_name, u_app.name AS approved_by_name
         FROM reservation_attribution_events rae
         LEFT JOIN users u_new ON u_new.id = rae.new_user_id
         LEFT JOIN users u_init ON u_init.id = rae.initiated_by_id
         LEFT JOIN users u_app ON u_app.id = rae.approved_by_id
         WHERE rae.reservation_id = ?
         ORDER BY rae.created_at ASC`,
        [reservationId]
      ).then(rowsOf),
      pool.query(
        `SELECT id, action, actor_id, actor_role, created_at
         FROM audit_logs
         WHERE LOWER(entity_type) = 'reservation' AND entity_id = ?
         ORDER BY created_at ASC`,
        [String(reservationId)]
      ).then(rowsOf),
      pool.query(
        `SELECT id, journal_number, entry_date, source_type, status, total_debit
         FROM journal_entries
         WHERE source_id = ? AND source_type LIKE '%RESERVATION%'
         ORDER BY created_at ASC`,
        [String(reservationId)]
      ).then(rowsOf).catch(() => []),
    ]);

    // Evidence classification (never present inferred links as verified)
    const verifiedSourceEvidence = [];
    const supportingEvidence = [];
    const missingEvidence = [];
    const conflictingEvidence = [];

    if (r.agent_id) {
      verifiedSourceEvidence.push(`Originating agent #${r.agent_id} (${r.agent_name || 'Agent'}) recorded on reservation.`);
    } else {
      missingEvidence.push('No agent referral (agent_id) recorded on reservation.');
    }

    if (r.created_by) {
      verifiedSourceEvidence.push(
        `Original creator user #${r.created_by} (${r.created_by_name})${r.created_by_employee_code ? ` • Employee ${r.created_by_employee_code}` : ''}.`
      );
    } else {
      missingEvidence.push('Original reservation creator (created_by) is NULL.');
    }

    const publicCreatedAudit = auditRows.find((a) => a.action === 'RESERVATION_CREATED' && String(a.actor_role || '').toUpperCase() === 'PUBLIC_GUEST');
    if (publicCreatedAudit) {
      verifiedSourceEvidence.push(`Audit log #${publicCreatedAudit.id} confirms PUBLIC_GUEST online booking creation (${publicCreatedAudit.created_at}).`);
    }

    if (r.assigned_staff_id) {
      supportingEvidence.push(`Operational assignee recorded: ${r.assigned_staff_name} (User #${r.assigned_staff_id}). Operational assignment alone is NOT sufficient proof of financial origination.`);
    }
    if (staffAssignRows.length > 0) {
      supportingEvidence.push(`${staffAssignRows.length} operational assignment event(s) recorded in reservation_staff_assignments.`);
    }
    if (payRows.length > 0) {
      supportingEvidence.push(`${payRows.length} payment transaction record(s) found.`);
    }
    if (auditRows.length > 0) {
      supportingEvidence.push(`${auditRows.length} reservation audit log event(s) available.`);
    } else {
      missingEvidence.push('No reservation audit_logs entries found.');
    }

    if (publicCreatedAudit && r.assigned_staff_id) {
      conflictingEvidence.push(
        `Booking originated via PUBLIC_GUEST (${r.source || 'ONLINE'}), while operational assignee is ${r.assigned_staff_name} (User #${r.assigned_staff_id}).`
      );
    }

    const operationalAssigneeOnly = Boolean(r.assigned_staff_id && !r.created_by && !r.agent_id);

    return {
      reservation: {
        id: Number(r.id),
        reservationCode: r.reservation_code,
        propertyId: Number(r.property_id),
        propertyName: r.property_name,
        status: r.status,
        paymentStatus: r.payment_status,
        totalAmount: roundMoney(r.total_amount),
        paidAmount: roundMoney(r.paid_amount),
        checkInDate: r.check_in_date,
        checkOutDate: r.check_out_date,
      },
      review: reviewRows[0] || null,
      reviewEvents,
      evidence: {
        bookingOrigin: {
          source: r.source || 'DIRECT',
          createdByUserId: r.created_by ? Number(r.created_by) : null,
          createdByName: r.created_by_name || null,
          createdByRole: r.created_by_role || null,
          employeeId: r.created_by_employee_id ? Number(r.created_by_employee_id) : null,
          employeeCode: r.created_by_employee_code || null,
          agentId: r.agent_id ? Number(r.agent_id) : null,
          agentName: r.agent_name || null,
          createdAt: r.created_at,
        },
        operationalHistory: {
          currentAssignedStaffId: r.assigned_staff_id ? Number(r.assigned_staff_id) : null,
          currentAssignedStaffName: r.assigned_staff_name || 'Unassigned',
          assignments: staffAssignRows,
        },
        financialHistory: {
          payments: payRows,
          attributions: attrRows,
          attributionEvents: attrEvents,
          accountingReferences: jeRows,
        },
        auditHistory: auditRows,
        classification: {
          verifiedSourceEvidence,
          supportingEvidence,
          missingEvidence,
          conflictingEvidence,
          operationalAssigneeOnly,
        },
      },
    };
  }

  /**
   * Transition UNREVIEWED / RETURNED_FOR_MORE_EVIDENCE / REJECTED -> UNDER_REVIEW.
   */
  static async startInvestigation(reservationId, requestingUser, req = null) {
    const role = this.enforceActionAccess(requestingUser);
    await this.syncQueue();

    return pool.withTransaction(async (conn) => {
      const rows = rowsOf(
        await conn.query(
          `SELECT har.*, r.property_id FROM historical_attribution_reviews har
           JOIN reservations r ON r.id = har.reservation_id
           WHERE har.reservation_id = ? FOR UPDATE`,
          [reservationId]
        )
      );
      if (!rows.length) throw new NotFoundError(`Historical review for reservation #${reservationId} not found.`);
      const rev = rows[0];
      this.enforcePropertyScope(requestingUser, role, rev.property_id);

      if (!['UNREVIEWED', 'RETURNED_FOR_MORE_EVIDENCE', 'REJECTED'].includes(rev.review_status)) {
        throw new ConflictError(`Cannot start investigation when status is ${rev.review_status}.`);
      }

      const updated = rowsOf(
        await conn.query(
          `UPDATE historical_attribution_reviews
           SET review_status = 'UNDER_REVIEW', investigator_id = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ? RETURNING *`,
          [Number(requestingUser.id), rev.id]
        )
      )[0];

      await conn.query(
        `INSERT INTO historical_attribution_review_events (review_id, reservation_id, from_status, to_status, actor_id, notes)
         VALUES (?, ?, ?, 'UNDER_REVIEW', ?, ?)`,
        [rev.id, reservationId, rev.review_status, Number(requestingUser.id), 'Investigation started.']
      );

      await AuditService.record({
        req,
        actorId: requestingUser.id,
        actorEmail: requestingUser.email,
        actorRole: role,
        action: 'HISTORICAL_ATTRIBUTION_INVESTIGATION_STARTED',
        entityType: 'historical_attribution_review',
        entityId: String(rev.id),
        newValues: { reservationId, reviewStatus: 'UNDER_REVIEW' },
      }).catch(() => {});

      return updated;
    });
  }

  /**
   * Submit an evidence-based correction proposal for independent approval.
   */
  static async submitCorrectionProposal(reservationId, payload = {}, requestingUser, req = null) {
    const role = this.enforceActionAccess(requestingUser);
    await this.syncQueue();

    const {
      proposedUserId = null,
      proposedAgentId = null,
      proposedAttributionType = 'CORRECTION_APPROVED',
      proposedAllocationPct = 100,
      proposedEffectiveAt = null,
      supportingEvidenceTypes = [],
      justification = '',
      limitationsAndConflicts = '',
    } = payload;

    if (!proposedUserId && !proposedAgentId) {
      throw new ValidationError('proposedUserId or proposedAgentId is required.');
    }
    if (!Array.isArray(supportingEvidenceTypes) || supportingEvidenceTypes.length === 0) {
      throw new ValidationError('At least one supporting evidence source must be identified.');
    }
    if (!justification || String(justification).trim().length < 15) {
      throw new ValidationError('A meaningful justification (at least 15 characters) is required.');
    }

    const resRows = rowsOf(await pool.query('SELECT * FROM reservations WHERE id = ? LIMIT 1', [reservationId]));
    if (!resRows.length) throw new NotFoundError(`Reservation #${reservationId} not found.`);
    const res = resRows[0];
    this.enforcePropertyScope(requestingUser, role, res.property_id);

    // Reject corrections based ONLY on operational assignee
    const cleanEvidence = supportingEvidenceTypes.map((e) => String(e).toUpperCase());
    const hasOnlyOperationalEvidence =
      cleanEvidence.every((e) => e === 'OPERATIONAL_ASSIGNEE') ||
      (cleanEvidence.length === 0);
    if (hasOnlyOperationalEvidence) {
      throw new ValidationError('Correction rejected: Current operational assignee alone is insufficient evidence for financial attribution.');
    }
    if (
      proposedUserId &&
      Number(proposedUserId) === Number(res.assigned_staff_id) &&
      !res.created_by &&
      !res.agent_id &&
      !cleanEvidence.some((e) => ['VERIFIED_SOURCE', 'AGENT_REFERRAL', 'BOOKING_ORIGIN', 'AUDIT_HISTORY', 'PAYMENT_RECORD'].includes(e))
    ) {
      throw new ValidationError('Correction rejected: Cannot attribute solely to operational assignee without verified originating evidence.');
    }

    let resolvedAgentId = proposedAgentId ? Number(proposedAgentId) : null;
    if (proposedUserId) {
      const targetUser = await FinancialAttributionService.resolveAuthorizedTargetUser(requestingUser, proposedUserId, res.property_id);
      if (!resolvedAgentId && targetUser.agent_id) {
        resolvedAgentId = Number(targetUser.agent_id);
      }
    }

    const pct = roundMoney(proposedAllocationPct);
    if (pct <= 0 || pct > 100) {
      throw new ValidationError('proposedAllocationPct must be between 0.01 and 100.');
    }

    return pool.withTransaction(async (conn) => {
      const revRows = rowsOf(
        await conn.query('SELECT * FROM historical_attribution_reviews WHERE reservation_id = ? FOR UPDATE', [reservationId])
      );
      if (!revRows.length) throw new NotFoundError('Review record not found.');
      const rev = revRows[0];

      if (!['UNREVIEWED', 'UNDER_REVIEW', 'RETURNED_FOR_MORE_EVIDENCE', 'REJECTED'].includes(rev.review_status)) {
        throw new ConflictError(`Cannot submit proposal when review status is ${rev.review_status}.`);
      }

      const effTs = proposedEffectiveAt
        ? new Date(proposedEffectiveAt).toISOString()
        : new Date(res.created_at || Date.now()).toISOString();

      const updated = rowsOf(
        await conn.query(
          `UPDATE historical_attribution_reviews
           SET review_status = 'SUBMITTED_FOR_APPROVAL',
               investigator_id = ?,
               proposed_user_id = ?,
               proposed_agent_id = ?,
               proposed_attribution_type = ?,
               proposed_allocation_pct = ?,
               proposed_effective_at = ?,
               supporting_evidence_types = ?,
               justification = ?,
               limitations_and_conflicts = ?,
               submitted_at = CURRENT_TIMESTAMP,
               approver_id = NULL,
               decision_at = NULL,
               decision_notes = NULL,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ? RETURNING *`,
          [
            Number(requestingUser.id),
            proposedUserId ? Number(proposedUserId) : null,
            resolvedAgentId,
            String(proposedAttributionType).toUpperCase(),
            pct,
            effTs,
            JSON.stringify(cleanEvidence),
            String(justification).trim(),
            limitationsAndConflicts ? String(limitationsAndConflicts).trim() : null,
            rev.id,
          ]
        )
      )[0];

      await conn.query(
        `INSERT INTO historical_attribution_review_events (review_id, reservation_id, from_status, to_status, actor_id, notes, evidence_snapshot)
         VALUES (?, ?, ?, 'SUBMITTED_FOR_APPROVAL', ?, ?, ?)`,
        [
          rev.id,
          reservationId,
          rev.review_status,
          Number(requestingUser.id),
          String(justification).trim(),
          JSON.stringify({ supportingEvidenceTypes: cleanEvidence, proposedUserId, proposedAgentId: resolvedAgentId, effectiveAt: effTs }),
        ]
      );

      await AuditService.record({
        req,
        actorId: requestingUser.id,
        actorEmail: requestingUser.email,
        actorRole: role,
        action: 'HISTORICAL_ATTRIBUTION_PROPOSAL_SUBMITTED',
        entityType: 'historical_attribution_review',
        entityId: String(rev.id),
        newValues: { reservationId, proposedUserId, proposedAgentId: resolvedAgentId, effectiveAt: effTs },
      }).catch(() => {});

      await NotificationsService.notifyRole('ADMIN', {
        type: 'HISTORICAL_ATTRIBUTION_SUBMITTED',
        title: 'Historical Attribution Proposal Awaiting Approval',
        message: `${requestingUser.name} submitted an attribution correction proposal (${rev.review_code}) for reservation #${res.reservation_code}.`,
        entityType: 'historical_attribution_review',
        entityId: rev.id,
        sourceEntityType: 'historical_attribution_review',
        sourceEntityId: rev.id,
      }).catch(() => {});

      return updated;
    });
  }

  /**
   * Independent second-person decision: APPROVED, REJECTED, or RETURNED_FOR_MORE_EVIDENCE.
   */
  static async reviewCorrectionProposal(reservationId, { decision, notes = '' } = {}, reviewingUser, req = null) {
    const role = this.enforceActionAccess(reviewingUser);
    const cleanDecision = String(decision || '').toUpperCase();
    if (!['APPROVED', 'REJECTED', 'RETURNED_FOR_MORE_EVIDENCE'].includes(cleanDecision)) {
      throw new ValidationError('decision must be APPROVED, REJECTED, or RETURNED_FOR_MORE_EVIDENCE.');
    }
    if (cleanDecision !== 'APPROVED' && (!notes || String(notes).trim().length < 5)) {
      throw new ValidationError('A reason/note (at least 5 characters) is required when rejecting or returning a proposal.');
    }

    return pool.withTransaction(async (conn) => {
      const revRows = rowsOf(
        await conn.query(
          `SELECT har.*, r.property_id, r.reservation_code, r.source, r.created_at AS res_created_at
           FROM historical_attribution_reviews har
           JOIN reservations r ON r.id = har.reservation_id
           WHERE har.reservation_id = ? FOR UPDATE`,
          [reservationId]
        )
      );
      if (!revRows.length) throw new NotFoundError(`Historical review for reservation #${reservationId} not found.`);
      const rev = revRows[0];
      this.enforcePropertyScope(reviewingUser, role, rev.property_id);

      if (rev.review_status !== 'SUBMITTED_FOR_APPROVAL') {
        throw new ConflictError(`Review ${rev.review_code} is ${rev.review_status} and cannot be decided.`);
      }

      // Mandatory independent second-person approval
      if (Number(rev.investigator_id) === Number(reviewingUser.id)) {
        throw new ForbiddenError('Separation of duties violation: Investigator cannot approve, reject, or return their own proposal.');
      }

      let approvedAttributionId = null;

      if (cleanDecision === 'APPROVED') {
        const activeAttrRows = rowsOf(
          await conn.query(
            `SELECT * FROM reservation_financial_attributions
             WHERE reservation_id = ? AND is_active = TRUE FOR UPDATE`,
            [reservationId]
          )
        );
        const stillUnattributed = activeAttrRows.some((a) => a.attribution_status === 'UNATTRIBUTED');
        if (!stillUnattributed) {
          throw new ConflictError('Conflicting attribution: Reservation is no longer UNATTRIBUTED.');
        }

        const effTs = rev.proposed_effective_at
          ? new Date(rev.proposed_effective_at).toISOString()
          : new Date(rev.res_created_at || Date.now()).toISOString();

        // Preserve original unattributed record by closing it at effective_at
        await conn.query(
          `UPDATE reservation_financial_attributions
           SET is_active = FALSE, effective_to = COALESCE(effective_to, ?)
           WHERE reservation_id = ? AND is_active = TRUE`,
          [effTs, reservationId]
        );

        const inserted = rowsOf(
          await conn.query(
            `INSERT INTO reservation_financial_attributions (
               reservation_id, original_source, original_credited_user_id, original_credited_agent_id,
               credited_user_id, credited_agent_id, attribution_status, attribution_type,
               allocation_pct, effective_from, is_active, provenance, notes,
               created_by_id, approved_by_id, approved_at
             ) VALUES (?, ?, NULL, NULL, ?, ?, 'ATTRIBUTED', 'CORRECTION_APPROVED', ?, ?, TRUE, ?, ?, ?, ?, CURRENT_TIMESTAMP)
             RETURNING id`,
            [
              reservationId,
              rev.source || 'DIRECT',
              rev.proposed_user_id || null,
              rev.proposed_agent_id || null,
              Number(rev.proposed_allocation_pct || 100),
              effTs,
              rev.review_code,
              rev.justification,
              rev.investigator_id,
              Number(reviewingUser.id),
            ]
          )
        )[0];
        approvedAttributionId = inserted.id;

        await conn.query(
          `INSERT INTO reservation_attribution_events (
             reservation_id, event_type, original_source, previous_user_id, previous_agent_id,
             new_user_id, new_agent_id, allocation_pct, effective_at,
             reason, explanation, initiated_by_id, approved_by_id, approved_at, audit_reference
           ) VALUES (?, 'CORRECTION_APPROVED', ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?)`,
          [
            reservationId,
            rev.source || 'DIRECT',
            rev.proposed_user_id || null,
            rev.proposed_agent_id || null,
            Number(rev.proposed_allocation_pct || 100),
            effTs,
            rev.justification,
            notes || 'Approved historical attribution correction.',
            rev.investigator_id,
            Number(reviewingUser.id),
            rev.review_code,
          ]
        );
      }

      const updated = rowsOf(
        await conn.query(
          `UPDATE historical_attribution_reviews
           SET review_status = ?,
               approver_id = ?,
               decision_at = CURRENT_TIMESTAMP,
               decision_notes = ?,
               approved_attribution_id = COALESCE(?, approved_attribution_id),
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ? RETURNING *`,
          [cleanDecision, Number(reviewingUser.id), notes || null, approvedAttributionId, rev.id]
        )
      )[0];

      await conn.query(
        `INSERT INTO historical_attribution_review_events (review_id, reservation_id, from_status, to_status, actor_id, notes)
         VALUES (?, ?, 'SUBMITTED_FOR_APPROVAL', ?, ?, ?)`,
        [rev.id, reservationId, cleanDecision, Number(reviewingUser.id), notes || `${cleanDecision} by ${reviewingUser.name}`]
      );

      await AuditService.record({
        req,
        actorId: reviewingUser.id,
        actorEmail: reviewingUser.email,
        actorRole: role,
        action: `HISTORICAL_ATTRIBUTION_${cleanDecision}`,
        entityType: 'historical_attribution_review',
        entityId: String(rev.id),
        newValues: { reservationId, decision: cleanDecision, approvedAttributionId, notes },
      }).catch(() => {});

      if (rev.investigator_id) {
        await NotificationsService.dispatchNotification({
          recipientId: rev.investigator_id,
          propertyId: rev.property_id,
          title: `Historical Attribution ${cleanDecision}: ${rev.reservation_code}`,
          message: `${reviewingUser.name} marked ${rev.review_code} as ${cleanDecision}.${notes ? ` Notes: ${notes}` : ''}`,
          category: 'APPROVAL',
          sourceEntityType: 'historical_attribution_review',
          sourceEntityId: rev.id,
        }).catch(() => {});
      }

      return updated;
    });
  }

  /**
   * Close a historical booking without attribution (remains UNATTRIBUTED).
   */
  static async closeWithoutAttribution(reservationId, { reason = '' } = {}, requestingUser, req = null) {
    const role = this.enforceActionAccess(requestingUser);
    if (!reason || String(reason).trim().length < 10) {
      throw new ValidationError('A documented reason (at least 10 characters) is required to close without attribution.');
    }

    return pool.withTransaction(async (conn) => {
      const revRows = rowsOf(
        await conn.query(
          `SELECT har.*, r.property_id FROM historical_attribution_reviews har
           JOIN reservations r ON r.id = har.reservation_id
           WHERE har.reservation_id = ? FOR UPDATE`,
          [reservationId]
        )
      );
      if (!revRows.length) throw new NotFoundError(`Historical review for reservation #${reservationId} not found.`);
      const rev = revRows[0];
      this.enforcePropertyScope(requestingUser, role, rev.property_id);

      if (rev.review_status === 'APPROVED') {
        throw new ConflictError('Cannot close an already approved attribution correction.');
      }

      const updated = rowsOf(
        await conn.query(
          `UPDATE historical_attribution_reviews
           SET review_status = 'CLOSED_UNATTRIBUTED',
               investigator_id = COALESCE(investigator_id, ?),
               decision_at = CURRENT_TIMESTAMP,
               decision_notes = ?,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ? RETURNING *`,
          [Number(requestingUser.id), String(reason).trim(), rev.id]
        )
      )[0];

      await conn.query(
        `INSERT INTO historical_attribution_review_events (review_id, reservation_id, from_status, to_status, actor_id, notes)
         VALUES (?, ?, ?, 'CLOSED_UNATTRIBUTED', ?, ?)`,
        [rev.id, reservationId, rev.review_status, Number(requestingUser.id), String(reason).trim()]
      );

      await AuditService.record({
        req,
        actorId: requestingUser.id,
        actorEmail: requestingUser.email,
        actorRole: role,
        action: 'HISTORICAL_ATTRIBUTION_CLOSED_UNATTRIBUTED',
        entityType: 'historical_attribution_review',
        entityId: String(rev.id),
        newValues: { reservationId, reason: String(reason).trim() },
      }).catch(() => {});

      return updated;
    });
  }
}

module.exports = HistoricalAttributionReviewService;
