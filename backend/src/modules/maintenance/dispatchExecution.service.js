const pool = require('../../db/pool');
const AuditService = require('../../core/audit/audit.service');
const NotificationsService = require('../notifications/notifications.service');
const ChatRepository = require('../chat/chat.repository');
const ChatService = require('../chat/chat.service');
const IdentityResolverService = require('../workforce/identityResolver.service');
const {
  ValidationError,
  NotFoundError,
  ForbiddenError,
  ConflictError,
} = require('../../core/errors/apiError');

const PROPERTY_SCOPED_ROLES = new Set(['MANAGER', 'OPERATIONS_MANAGER', 'STAFF', 'RECEPTIONIST']);
const MANAGER_REVIEW_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER']);
const IDENTITY_ADMIN_ROLES = new Set(['SUPER_ADMIN', 'ADMIN']);

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (deg) => (Number(deg) * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 100) / 100;
}

function unwrapRows(raw) {
  return Array.isArray(raw?.[0]) ? raw[0] : raw;
}

class DispatchExecutionService {
  static assertPropertyScope(user, propertyId) {
    if (!user) return;
    const role = String(user.role || '').toUpperCase();
    if (PROPERTY_SCOPED_ROLES.has(role)) {
      const assignedProp = Number(user.propertyId);
      if (!Number.isInteger(assignedProp) || assignedProp < 1) {
        throw new ForbiddenError('Access denied: User is not assigned to any property.');
      }
      if (Number(propertyId) !== assignedProp) {
        throw new ForbiddenError('Access denied: Work order belongs to another property.');
      }
    }
  }

  static async getWorkOrderOrThrow(maintenanceId, user) {
    const id = Number(maintenanceId);
    if (!Number.isInteger(id) || id < 1) {
      throw new ValidationError('Valid maintenance work order ID is required.');
    }
    const rows = await pool.query(
      `SELECT mr.*, p.name AS property_name, p.latitude AS prop_lat, p.longitude AS prop_lng,
              COALESCE(p.geofence_radius_meters, 250) AS geofence_radius_meters,
              a.unit_number, a.unit_name
       FROM maintenance_requests mr
       JOIN properties p ON p.id = mr.property_id
       LEFT JOIN apartments a ON a.id = mr.apartment_id
       WHERE mr.id = ? LIMIT 1`,
      [id]
    );
    if (!rows || rows.length === 0) {
      throw new NotFoundError(`Maintenance work order #${id} not found.`);
    }
    const record = rows[0];
    this.assertPropertyScope(user, record.property_id);
    return record;
  }

  static async notifyManagersChatAndBell({ propertyId, maintenanceId, issueCode, heading, summary, eventKey, priority = 'HIGH', excludeUserId = null }) {
    try {
      const managers = await pool.query(
        `SELECT id, name, role, property_id FROM users
         WHERE status = 'ACTIVE'
           AND UPPER(role) IN ('MANAGER', 'OPERATIONS_MANAGER', 'ADMIN', 'SUPER_ADMIN')
           AND (property_id IS NULL OR property_id = ?)
         ORDER BY CASE WHEN UPPER(role) IN ('MANAGER', 'OPERATIONS_MANAGER') THEN 0 ELSE 1 END, id ASC`,
        [propertyId]
      );
      const recipients = (managers || []).filter((m) => Number(m.id) !== Number(excludeUserId));
      for (const mgr of recipients) {
        await NotificationsService.dispatchNotification({
          recipientId: mgr.id,
          propertyId,
          title: `${heading}: ${issueCode}`,
          message: summary,
          category: 'MAINTENANCE',
          priority,
          sourceEntityType: 'maintenance',
          sourceEntityId: String(maintenanceId),
          linkUrl: `/app/maintenance?id=${maintenanceId}`,
        }).catch(() => {});
      }

      if (managers && managers.length >= 2) {
        const sender = managers[0];
        const groupThread = await ChatRepository.findOrCreateManagementGroupThread(
          sender,
          managers.map((m) => Number(m.id))
        );
        if (groupThread?.id) {
          await ChatService.publishSystemEventMessage({
            threadId: groupThread.id,
            actorUser: sender,
            eventType: 'MAINTENANCE_DISPATCH_EVENT',
            eventReferenceId: eventKey,
            content: `[${issueCode}] ${heading}\n${summary}`,
            contextEntityType: 'MAINTENANCE',
            contextEntityId: String(maintenanceId),
            deepLinkUrl: `/app/maintenance?id=${maintenanceId}`,
            metadata: { heading, actionLabel: 'OPEN WORK ORDER', maintenanceId, issueCode, propertyId },
            priority,
          }).catch(() => {});
        }
      }
    } catch (_) {
      // Non-fatal notification delivery
    }
  }

  // ── 1. Technician Identity Mapping (Admin / Super Admin only) ──
  static async getIdentityCandidates(user) {
    if (!IDENTITY_ADMIN_ROLES.has(String(user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Only Administrators may inspect or confirm technician identity mappings.');
    }

    const unlinkedUsers = await pool.query(
      `SELECT u.id, u.name, u.email, u.role, u.status, u.property_id, p.name AS property_name
       FROM users u
       LEFT JOIN properties p ON p.id = u.property_id
       WHERE u.status = 'ACTIVE'
         AND UPPER(u.role) IN ('STAFF', 'MANAGER', 'OPERATIONS_MANAGER', 'ADMIN')
         AND NOT EXISTS (SELECT 1 FROM employees e WHERE e.user_id = u.id)
       ORDER BY u.id ASC`
    );

    const unlinkedEmployees = await pool.query(
      `SELECT e.id, e.employee_code, e.full_name, e.email, e.department, e.job_title, e.employment_status, e.property_id, p.name AS property_name
       FROM employees e
       LEFT JOIN properties p ON p.id = e.property_id
       WHERE e.user_id IS NULL
       ORDER BY e.id ASC`
    );

    const confirmedMappings = await pool.query(
      `SELECT e.id AS employee_id, e.employee_code, e.full_name, e.email AS employee_email, e.department, e.job_title, e.employment_status,
              u.id AS user_id, u.name AS user_name, u.email AS user_email, u.role AS user_role, u.status AS user_status
       FROM employees e
       JOIN users u ON u.id = e.user_id
       ORDER BY e.id ASC`
    );

    const candidatePairs = [];
    for (const u of unlinkedUsers) {
      const uEmail = String(u.email || '').trim().toLowerCase();
      for (const e of unlinkedEmployees) {
        if (uEmail && uEmail === String(e.email || '').trim().toLowerCase()) {
          candidatePairs.push({
            user: u,
            employee: e,
            matchSignal: 'CORPORATE_EMAIL_CANDIDATE',
            requiresExplicitConfirmation: true,
          });
        }
      }
    }

    return {
      unlinkedUsers,
      unlinkedEmployees,
      candidatePairs,
      confirmedMappings,
    };
  }

  static async confirmIdentityMapping({ userId, employeeId, notes = null }, user, req = null) {
    if (!IDENTITY_ADMIN_ROLES.has(String(user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Only Administrators may confirm technician user-to-employee mappings.');
    }
    const uId = Number(userId);
    const eId = Number(employeeId);
    if (!Number.isInteger(uId) || uId < 1 || !Number.isInteger(eId) || eId < 1) {
      throw new ValidationError('Valid userId and employeeId are required.');
    }

    await pool.withTransaction(async (conn) => {
      const uRaw = await conn.query('SELECT id, name, email, role, status FROM users WHERE id = ? FOR UPDATE', [uId]);
      const uRows = unwrapRows(uRaw);
      if (!uRows || uRows.length === 0) throw new NotFoundError(`User #${uId} not found.`);

      const eRaw = await conn.query('SELECT id, employee_code, full_name, email, user_id, employment_status FROM employees WHERE id = ? FOR UPDATE', [eId]);
      const eRows = unwrapRows(eRaw);
      if (!eRows || eRows.length === 0) throw new NotFoundError(`Employee #${eId} not found.`);

      const emp = eRows[0];
      if (emp.user_id && Number(emp.user_id) !== uId) {
        throw new ConflictError(`Employee ${emp.employee_code} is already linked to User #${emp.user_id}.`);
      }

      const existingUserLink = unwrapRows(
        await conn.query('SELECT id, employee_code FROM employees WHERE user_id = ? AND id != ?', [uId, eId])
      );
      if (existingUserLink && existingUserLink.length > 0) {
        throw new ConflictError(`User #${uId} is already linked to Employee ${existingUserLink[0].employee_code}.`);
      }

      await conn.query('UPDATE employees SET user_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [uId, eId]);
      const signal =
        String(uRows[0].email || '').toLowerCase() === String(emp.email || '').toLowerCase()
          ? 'EMAIL_CANDIDATE'
          : 'MANUAL_ADMIN';
      await conn.query(
        `INSERT INTO technician_identity_audit_logs (user_id, employee_id, action, match_signal, performed_by_id, notes)
         VALUES (?, ?, 'CONFIRMED', ?, ?, ?)`,
        [uId, eId, signal, user.id, notes || null]
      );
    });

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'TECHNICIAN_IDENTITY_CONFIRMED',
      entityType: 'employee',
      entityId: String(eId),
      newValues: { userId: uId, employeeId: eId, notes },
    });

    return { userId: uId, employeeId: eId, confirmed: true };
  }

  static async unlinkIdentityMapping({ employeeId, notes = null }, user, req = null) {
    if (!IDENTITY_ADMIN_ROLES.has(String(user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Only Administrators may unlink technician identity mappings.');
    }
    const eId = Number(employeeId);
    if (!Number.isInteger(eId) || eId < 1) throw new ValidationError('Valid employeeId is required.');

    const rows = await pool.query('SELECT id, user_id FROM employees WHERE id = ? LIMIT 1', [eId]);
    if (!rows || rows.length === 0) throw new NotFoundError(`Employee #${eId} not found.`);
    const prevUserId = rows[0].user_id;
    if (!prevUserId) return { employeeId: eId, unlinked: false };

    await pool.query('UPDATE employees SET user_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [eId]);
    await pool.query(
      `INSERT INTO technician_identity_audit_logs (user_id, employee_id, action, match_signal, performed_by_id, notes)
       VALUES (?, ?, 'UNLINKED', 'MANUAL_ADMIN', ?, ?)`,
      [prevUserId, eId, user.id, notes || null]
    );
    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'TECHNICIAN_IDENTITY_UNLINKED',
      entityType: 'employee',
      entityId: String(eId),
      oldValues: { userId: prevUserId },
    });

    return { employeeId: eId, previousUserId: prevUserId, unlinked: true };
  }

  // ── 2. Technician Assignment Queue & Field Execution ──
  static async getMyAssignments(user) {
    const rows = await pool.query(
      `SELECT mr.*, md.id AS dispatch_id, md.acceptance_status, md.arrival_status, md.execution_stage,
              md.dispatch_reason, md.created_at AS dispatched_at, md.accepted_at, md.arrived_at,
              md.completion_submitted_at, md.escalated_at,
              p.name AS property_name, p.code AS property_code,
              a.unit_number, a.unit_name
       FROM maintenance_requests mr
       JOIN maintenance_dispatches md ON md.maintenance_id = mr.id AND md.is_current = TRUE
       JOIN properties p ON p.id = mr.property_id
       LEFT JOIN apartments a ON a.id = mr.apartment_id
       WHERE md.technician_user_id = ?
         AND mr.status IN ('OPEN', 'IN_PROGRESS')
       ORDER BY
         CASE mr.priority WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END,
         md.created_at DESC`,
      [user.id]
    );
    return rows || [];
  }

  static async getCurrentDispatchOrThrow(maintenanceId) {
    const rows = await pool.query(
      'SELECT * FROM maintenance_dispatches WHERE maintenance_id = ? AND is_current = TRUE LIMIT 1',
      [Number(maintenanceId)]
    );
    if (!rows || rows.length === 0) {
      throw new NotFoundError('No active technician dispatch found for this work order.');
    }
    return rows[0];
  }

  static assertAssignedTechnician(dispatch, user) {
    if (Number(dispatch.technician_user_id) !== Number(user?.id)) {
      throw new ForbiddenError('Access denied: Only the currently assigned technician may perform this field action.');
    }
  }

  static async acceptDispatch(maintenanceId, user, req = null) {
    const record = await this.getWorkOrderOrThrow(maintenanceId, user);
    const dispatch = await this.getCurrentDispatchOrThrow(record.id);
    this.assertAssignedTechnician(dispatch, user);

    if (['RESOLVED', 'CANCELLED'].includes(record.status)) {
      throw new ValidationError(`Work order is already ${record.status}.`);
    }
    if (dispatch.acceptance_status === 'ACCEPTED') {
      return dispatch;
    }

    await pool.query(
      `UPDATE maintenance_dispatches
       SET acceptance_status = 'ACCEPTED', accepted_at = CURRENT_TIMESTAMP,
           execution_stage = CASE WHEN execution_stage = 'DISPATCHED' THEN 'ACCEPTED' ELSE execution_stage END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [dispatch.id]
    );
    await pool.query(
      `INSERT INTO maintenance_execution_events (maintenance_id, dispatch_id, actor_user_id, event_type, summary)
       VALUES (?, ?, ?, 'ACCEPTED', ?)`,
      [record.id, dispatch.id, user.id, `${user.name} accepted the dispatch assignment.`]
    );
    await pool.query(
      `INSERT INTO maintenance_dispatch_history (maintenance_id, dispatch_id, previous_technician_id, new_technician_id, action, actor_user_id, reason)
       VALUES (?, ?, ?, ?, 'ACCEPTED', ?, 'Technician accepted assignment')`,
      [record.id, dispatch.id, user.id, user.id, user.id]
    );

    await this.notifyManagersChatAndBell({
      propertyId: record.property_id,
      maintenanceId: record.id,
      issueCode: record.issue_code,
      heading: 'DISPATCH ACCEPTED',
      summary: `${user.name} accepted work order ${record.issue_code} (${record.issue_title}).`,
      eventKey: `MAINT:${record.id}:DISP:${dispatch.id}:ACCEPTED`,
      priority: 'NORMAL',
      excludeUserId: user.id,
    });

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'MAINTENANCE_DISPATCH_ACCEPTED',
      entityType: 'maintenance',
      entityId: String(record.id),
    });

    return this.getCurrentDispatchOrThrow(record.id);
  }

  static async rejectDispatch(maintenanceId, { reason }, user, req = null) {
    const record = await this.getWorkOrderOrThrow(maintenanceId, user);
    const dispatch = await this.getCurrentDispatchOrThrow(record.id);
    this.assertAssignedTechnician(dispatch, user);

    if (!reason || !String(reason).trim()) {
      throw new ValidationError('A rejection reason is mandatory when declining a dispatch assignment.');
    }
    const cleanReason = String(reason).trim();

    await pool.query(
      `UPDATE maintenance_dispatches
       SET acceptance_status = 'REJECTED', rejected_at = CURRENT_TIMESTAMP, rejection_reason = ?,
           execution_stage = 'REJECTED', updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [cleanReason, dispatch.id]
    );
    await pool.query(
      `INSERT INTO maintenance_execution_events (maintenance_id, dispatch_id, actor_user_id, event_type, summary)
       VALUES (?, ?, ?, 'REJECTED', ?)`,
      [record.id, dispatch.id, user.id, `${user.name} rejected dispatch: ${cleanReason}`]
    );
    await pool.query(
      `INSERT INTO maintenance_dispatch_history (maintenance_id, dispatch_id, previous_technician_id, new_technician_id, action, actor_user_id, reason)
       VALUES (?, ?, ?, NULL, 'REJECTED', ?, ?)`,
      [record.id, dispatch.id, user.id, user.id, cleanReason]
    );

    await this.notifyManagersChatAndBell({
      propertyId: record.property_id,
      maintenanceId: record.id,
      issueCode: record.issue_code,
      heading: 'DISPATCH REJECTED — REASSIGNMENT NEEDED',
      summary: `${user.name} rejected ${record.issue_code}: ${cleanReason}`,
      eventKey: `MAINT:${record.id}:DISP:${dispatch.id}:REJECTED`,
      priority: 'HIGH',
      excludeUserId: user.id,
    });

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'MAINTENANCE_DISPATCH_REJECTED',
      entityType: 'maintenance',
      entityId: String(record.id),
      newValues: { reason: cleanReason },
    });

    return this.getCurrentDispatchOrThrow(record.id);
  }

  static async recordArrival(maintenanceId, { latitude = null, longitude = null, accuracyMeters = null } = {}, user, req = null) {
    const record = await this.getWorkOrderOrThrow(maintenanceId, user);
    const dispatch = await this.getCurrentDispatchOrThrow(record.id);
    this.assertAssignedTechnician(dispatch, user);

    if (dispatch.acceptance_status === 'REJECTED') {
      throw new ValidationError('Cannot record arrival on a rejected dispatch.');
    }

    const hasCoords = latitude !== null && longitude !== null && latitude !== '' && longitude !== '' && !isNaN(Number(latitude)) && !isNaN(Number(longitude));
    const hasPropCoords = record.prop_lat !== null && record.prop_lng !== null;

    let arrivalStatus = 'LOCATION_UNAVAILABLE';
    let distanceMeters = null;

    if (hasCoords && hasPropCoords) {
      distanceMeters = haversineMeters(Number(latitude), Number(longitude), Number(record.prop_lat), Number(record.prop_lng));
      const radius = Number(record.geofence_radius_meters || 250);
      arrivalStatus = distanceMeters <= radius ? 'PROXIMITY_VERIFIED' : 'PROXIMITY_UNVERIFIED';
    } else if (hasCoords) {
      arrivalStatus = 'PROXIMITY_UNVERIFIED';
    }

    await pool.query(
      `UPDATE maintenance_dispatches
       SET acceptance_status = CASE WHEN acceptance_status = 'PENDING_ACCEPTANCE' THEN 'ACCEPTED' ELSE acceptance_status END,
           accepted_at = COALESCE(accepted_at, CURRENT_TIMESTAMP),
           arrival_status = ?, arrived_at = CURRENT_TIMESTAMP,
           arrival_latitude = ?, arrival_longitude = ?, arrival_accuracy_meters = ?, arrival_distance_meters = ?,
           execution_stage = 'ARRIVED', updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [
        arrivalStatus,
        hasCoords ? Number(latitude) : null,
        hasCoords ? Number(longitude) : null,
        accuracyMeters !== null && accuracyMeters !== '' ? Number(accuracyMeters) : null,
        distanceMeters,
        dispatch.id,
      ]
    );

    const summary =
      arrivalStatus === 'PROXIMITY_VERIFIED'
        ? `${user.name} arrived at property (proximity verified: ${distanceMeters}m).`
        : arrivalStatus === 'PROXIMITY_UNVERIFIED'
        ? `${user.name} recorded arrival (proximity unverified${distanceMeters !== null ? `: ${distanceMeters}m` : ''}).`
        : `${user.name} recorded arrival (location telemetry unavailable).`;

    await pool.query(
      `INSERT INTO maintenance_execution_events (maintenance_id, dispatch_id, actor_user_id, event_type, summary, metadata_json)
       VALUES (?, ?, ?, 'ARRIVAL', ?, ?)`,
      [record.id, dispatch.id, user.id, summary, JSON.stringify({ arrivalStatus, distanceMeters })]
    );

    await this.notifyManagersChatAndBell({
      propertyId: record.property_id,
      maintenanceId: record.id,
      issueCode: record.issue_code,
      heading: 'TECHNICIAN ARRIVAL',
      summary,
      eventKey: `MAINT:${record.id}:DISP:${dispatch.id}:ARRIVAL`,
      priority: 'NORMAL',
      excludeUserId: user.id,
    });

    return this.getCurrentDispatchOrThrow(record.id);
  }

  static async submitGeofenceException(maintenanceId, { reason, latitude = null, longitude = null, accuracyMeters = null }, user, req = null) {
    const record = await this.getWorkOrderOrThrow(maintenanceId, user);
    const dispatch = await this.getCurrentDispatchOrThrow(record.id);
    this.assertAssignedTechnician(dispatch, user);

    if (!reason || !String(reason).trim()) {
      throw new ValidationError('Geofence exception reason is required.');
    }

    const ins = await pool.query(
      `INSERT INTO maintenance_geofence_exceptions (
         maintenance_id, dispatch_id, property_id, technician_user_id, reason,
         latitude, longitude, accuracy_meters, distance_meters, status
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')`,
      [
        record.id,
        dispatch.id,
        record.property_id,
        user.id,
        String(reason).trim(),
        latitude !== null && latitude !== '' ? Number(latitude) : dispatch.arrival_latitude,
        longitude !== null && longitude !== '' ? Number(longitude) : dispatch.arrival_longitude,
        accuracyMeters !== null && accuracyMeters !== '' ? Number(accuracyMeters) : dispatch.arrival_accuracy_meters,
        dispatch.arrival_distance_meters,
      ]
    );

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'MAINTENANCE_GEOFENCE_EXCEPTION_SUBMITTED',
      entityType: 'maintenance',
      entityId: String(record.id),
      newValues: { reason: String(reason).trim() },
    });

    const rows = await pool.query('SELECT * FROM maintenance_geofence_exceptions WHERE id = ?', [ins.insertId]);
    return rows[0];
  }

  static async reviewGeofenceException(maintenanceId, exId, { decision, reviewNotes = null }, user, req = null) {
    if (!MANAGER_REVIEW_ROLES.has(String(user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Only Managers, Operations Managers, or Admins may review geofence exceptions.');
    }
    const record = await this.getWorkOrderOrThrow(maintenanceId, user);
    const rows = await pool.query(
      'SELECT * FROM maintenance_geofence_exceptions WHERE id = ? AND maintenance_id = ? LIMIT 1',
      [Number(exId), record.id]
    );
    if (!rows || rows.length === 0) throw new NotFoundError('Geofence exception not found.');
    const ex = rows[0];
    if (Number(ex.technician_user_id) === Number(user.id)) {
      throw new ForbiddenError('Technicians cannot approve or review their own geofence exceptions.');
    }
    const norm = String(decision || '').toUpperCase();
    if (!['APPROVED', 'REJECTED'].includes(norm)) {
      throw new ValidationError('Decision must be APPROVED or REJECTED.');
    }

    // Explicitly does NOT alter attendance_records
    await pool.query(
      `UPDATE maintenance_geofence_exceptions
       SET status = ?, reviewed_by_id = ?, reviewed_at = CURRENT_TIMESTAMP, review_notes = ?
       WHERE id = ?`,
      [norm, user.id, reviewNotes || null, ex.id]
    );

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: `MAINTENANCE_GEOFENCE_EXCEPTION_${norm}`,
      entityType: 'maintenance',
      entityId: String(record.id),
      newValues: { exceptionId: ex.id, decision: norm, reviewNotes },
    });

    const updated = await pool.query('SELECT * FROM maintenance_geofence_exceptions WHERE id = ?', [ex.id]);
    return updated[0];
  }

  static async recordProgress(maintenanceId, { summary, isBlocker = false, blockerReason = null, requestAssistance = false }, user, req = null) {
    const record = await this.getWorkOrderOrThrow(maintenanceId, user);
    const dispatch = await this.getCurrentDispatchOrThrow(record.id);
    this.assertAssignedTechnician(dispatch, user);

    if (['RESOLVED', 'CANCELLED'].includes(record.status)) {
      throw new ValidationError(`Cannot record progress on ${record.status} work order.`);
    }
    const text = String(summary || blockerReason || '').trim();
    if (!text) throw new ValidationError('Progress summary or blocker description is required.');

    const eventType = requestAssistance ? 'ASSISTANCE_REQUEST' : isBlocker ? 'DELAY_BLOCKER' : 'PROGRESS_UPDATE';
    const nextStage = isBlocker ? 'BLOCKED' : 'IN_EXECUTION';

    await pool.query(
      `UPDATE maintenance_dispatches SET execution_stage = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [nextStage, dispatch.id]
    );
    const ins = await pool.query(
      `INSERT INTO maintenance_execution_events (
         maintenance_id, dispatch_id, actor_user_id, event_type, summary, is_blocker, assistance_requested
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [record.id, dispatch.id, user.id, eventType, text, Boolean(isBlocker), Boolean(requestAssistance)]
    );

    if (isBlocker || requestAssistance) {
      await this.notifyManagersChatAndBell({
        propertyId: record.property_id,
        maintenanceId: record.id,
        issueCode: record.issue_code,
        heading: requestAssistance ? 'TECHNICIAN ASSISTANCE REQUESTED' : 'MAINTENANCE DELAY / BLOCKER',
        summary: `${user.name}: ${text}`,
        eventKey: `MAINT:${record.id}:EVT:${ins.insertId}`,
        priority: 'HIGH',
        excludeUserId: user.id,
      });
    }

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: `MAINTENANCE_${eventType}`,
      entityType: 'maintenance',
      entityId: String(record.id),
      newValues: { summary: text, isBlocker, requestAssistance },
    });

    const rows = await pool.query('SELECT * FROM maintenance_execution_events WHERE id = ?', [ins.insertId]);
    return rows[0];
  }

  // ── 3. Evidence Exemptions & Completion Submission ──
  static async submitEvidenceExemption(maintenanceId, { reason, evidenceCategory = 'BEFORE_AFTER' }, user, req = null) {
    const record = await this.getWorkOrderOrThrow(maintenanceId, user);
    if (!reason || !String(reason).trim()) {
      throw new ValidationError('A reason is required to request an evidence exemption.');
    }
    const cat = String(evidenceCategory || 'BEFORE_AFTER').toUpperCase();
    if (!['BEFORE', 'DURING', 'AFTER', 'BEFORE_AFTER'].includes(cat)) {
      throw new ValidationError('Invalid evidence category for exemption.');
    }

    const ins = await pool.query(
      `INSERT INTO maintenance_evidence_exemptions (maintenance_id, property_id, evidence_category, requested_by_id, reason, status)
       VALUES (?, ?, ?, ?, ?, 'PENDING')`,
      [record.id, record.property_id, cat, user.id, String(reason).trim()]
    );

    await this.notifyManagersChatAndBell({
      propertyId: record.property_id,
      maintenanceId: record.id,
      issueCode: record.issue_code,
      heading: 'EVIDENCE EXEMPTION REQUESTED',
      summary: `${user.name} requested an evidence exemption (${cat}) for ${record.issue_code}: ${String(reason).trim()}`,
      eventKey: `MAINT:${record.id}:EVEX:${ins.insertId}`,
      priority: 'HIGH',
      excludeUserId: user.id,
    });

    const rows = await pool.query('SELECT * FROM maintenance_evidence_exemptions WHERE id = ?', [ins.insertId]);
    return rows[0];
  }

  static async reviewEvidenceExemption(maintenanceId, exId, { decision, reviewNotes = null }, user, req = null) {
    if (!MANAGER_REVIEW_ROLES.has(String(user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Only Managers, Operations Managers, or Admins may review evidence exemptions.');
    }
    const record = await this.getWorkOrderOrThrow(maintenanceId, user);
    const rows = await pool.query(
      'SELECT * FROM maintenance_evidence_exemptions WHERE id = ? AND maintenance_id = ? LIMIT 1',
      [Number(exId), record.id]
    );
    if (!rows || rows.length === 0) throw new NotFoundError('Evidence exemption request not found.');
    const ex = rows[0];

    if (Number(ex.requested_by_id) === Number(user.id)) {
      throw new ForbiddenError('Self-approval is prohibited: Technicians cannot approve their own evidence exemptions.');
    }
    const norm = String(decision || '').toUpperCase();
    if (!['APPROVED', 'REJECTED'].includes(norm)) {
      throw new ValidationError('Decision must be APPROVED or REJECTED.');
    }

    await pool.query(
      `UPDATE maintenance_evidence_exemptions
       SET status = ?, reviewed_by_id = ?, reviewed_at = CURRENT_TIMESTAMP, review_notes = ?
       WHERE id = ?`,
      [norm, user.id, reviewNotes || null, ex.id]
    );

    await NotificationsService.dispatchNotification({
      recipientId: ex.requested_by_id,
      propertyId: record.property_id,
      title: `Evidence Exemption ${norm}: ${record.issue_code}`,
      message: `Your evidence exemption request was ${norm.toLowerCase()}${reviewNotes ? `: ${reviewNotes}` : '.'}`,
      category: 'MAINTENANCE',
      priority: 'NORMAL',
      sourceEntityType: 'maintenance',
      sourceEntityId: String(record.id),
    }).catch(() => {});

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: `MAINTENANCE_EVIDENCE_EXEMPTION_${norm}`,
      entityType: 'maintenance',
      entityId: String(record.id),
      newValues: { exemptionId: ex.id, decision: norm, reviewNotes },
    });

    const updated = await pool.query('SELECT * FROM maintenance_evidence_exemptions WHERE id = ?', [ex.id]);
    return updated[0];
  }

  static async submitCompletionReport(maintenanceId, payload, user, req = null) {
    const record = await this.getWorkOrderOrThrow(maintenanceId, user);
    const dispatch = await this.getCurrentDispatchOrThrow(record.id);

    const role = String(user?.role || '').toUpperCase();
    if (role === 'STAFF' || Number(dispatch.technician_user_id) === Number(user.id)) {
      this.assertAssignedTechnician(dispatch, user);
    } else if (!MANAGER_REVIEW_ROLES.has(role)) {
      throw new ForbiddenError('Unauthorized to submit completion report.');
    }

    if (['RESOLVED', 'CANCELLED'].includes(record.status)) {
      throw new ValidationError(`Cannot submit completion for ${record.status} work order.`);
    }

    const existing = await pool.query('SELECT id FROM maintenance_completion_reports WHERE maintenance_id = ? LIMIT 1', [record.id]);
    if (existing && existing.length > 0) {
      throw new ConflictError('A completion report has already been submitted for this work order.');
    }

    const {
      workPerformed,
      rootCause,
      repairOutcome,
      materialsUsed = null,
      labourMinutes = null,
      partsReplaced = null,
      outstandingIssues = null,
      recommendations = null,
      actualCost = null,
    } = payload || {};

    if (!workPerformed || !String(workPerformed).trim()) throw new ValidationError('Work performed is required.');
    if (!rootCause || !String(rootCause).trim()) throw new ValidationError('Root cause / diagnosis is required.');
    const outcome = String(repairOutcome || 'FIXED').toUpperCase();
    if (!['FIXED', 'PARTIAL_FIX', 'TEMPORARY_MITIGATION', 'REQUIRES_PARTS'].includes(outcome)) {
      throw new ValidationError('Invalid repair outcome.');
    }

    // Verify before & after evidence OR approved exemption
    const evRows = await pool.query(
      `SELECT evidence_category FROM operational_evidence_attachments WHERE maintenance_id = ?`,
      [record.id]
    );
    const cats = new Set((evRows || []).map((r) => String(r.evidence_category || '').toUpperCase()));
    const hasBeforeAndAfter = cats.has('BEFORE') && cats.has('AFTER');

    const approvedExRows = await pool.query(
      `SELECT id FROM maintenance_evidence_exemptions WHERE maintenance_id = ? AND status = 'APPROVED' ORDER BY id DESC LIMIT 1`,
      [record.id]
    );
    const approvedExId = approvedExRows?.[0]?.id || null;

    if (!hasBeforeAndAfter && !approvedExId) {
      throw new ValidationError(
        'Before-and-after photographic evidence (or an approved Manager evidence exemption) is required before submitting completion.'
      );
    }

    const ins = await pool.query(
      `INSERT INTO maintenance_completion_reports (
         maintenance_id, dispatch_id, submitted_by_id, work_performed, root_cause, repair_outcome,
         materials_used, labour_minutes, parts_replaced, outstanding_issues, recommendations,
         actual_cost, evidence_satisfied, exemption_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        record.id,
        dispatch.id,
        user.id,
        String(workPerformed).trim(),
        String(rootCause).trim(),
        outcome,
        materialsUsed ? String(materialsUsed).trim() : null,
        labourMinutes !== null && labourMinutes !== '' ? Number(labourMinutes) : null,
        partsReplaced ? String(partsReplaced).trim() : null,
        outstandingIssues ? String(outstandingIssues).trim() : null,
        recommendations ? String(recommendations).trim() : null,
        actualCost !== null && actualCost !== '' ? Number(actualCost) : null,
        hasBeforeAndAfter,
        approvedExId,
      ]
    );

    await pool.query(
      `UPDATE maintenance_dispatches
       SET execution_stage = 'COMPLETION_SUBMITTED', completion_submitted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [dispatch.id]
    );
    await pool.query(
      `INSERT INTO maintenance_execution_events (maintenance_id, dispatch_id, actor_user_id, event_type, summary)
       VALUES (?, ?, ?, 'COMPLETION_SUBMITTED', ?)`,
      [record.id, dispatch.id, user.id, `${user.name} submitted completion report (${outcome}) awaiting Manager resolution.`]
    );

    await this.notifyManagersChatAndBell({
      propertyId: record.property_id,
      maintenanceId: record.id,
      issueCode: record.issue_code,
      heading: 'COMPLETION SUBMITTED — REVIEW & RESOLVE',
      summary: `${user.name} submitted completion for ${record.issue_code} (${outcome}). Please review and resolve.`,
      eventKey: `MAINT:${record.id}:COMPLETION:${ins.insertId}`,
      priority: 'HIGH',
      excludeUserId: user.id,
    });

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'MAINTENANCE_COMPLETION_SUBMITTED',
      entityType: 'maintenance',
      entityId: String(record.id),
      newValues: { outcome, actualCost },
    });

    const rows = await pool.query('SELECT * FROM maintenance_completion_reports WHERE id = ?', [ins.insertId]);
    return rows[0];
  }

  // ── 4. Overdue Monitoring, Escalation & Full Execution Timeline ──
  static async escalateDispatch(maintenanceId, { reason }, user, req = null) {
    if (!MANAGER_REVIEW_ROLES.has(String(user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Only Managers, Operations Managers, or Admins may escalate dispatches.');
    }
    const record = await this.getWorkOrderOrThrow(maintenanceId, user);
    const dispatch = await this.getCurrentDispatchOrThrow(record.id);
    const cleanReason = String(reason || 'Overdue / unaccepted maintenance dispatch escalated').trim();

    await pool.query(
      `UPDATE maintenance_dispatches SET escalated_at = CURRENT_TIMESTAMP, escalation_reason = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [cleanReason, dispatch.id]
    );
    await pool.query(
      `INSERT INTO maintenance_execution_events (maintenance_id, dispatch_id, actor_user_id, event_type, summary)
       VALUES (?, ?, ?, 'ESCALATED', ?)`,
      [record.id, dispatch.id, user.id, `Escalated by ${user.name}: ${cleanReason}`]
    );

    await this.notifyManagersChatAndBell({
      propertyId: record.property_id,
      maintenanceId: record.id,
      issueCode: record.issue_code,
      heading: 'MAINTENANCE ESCALATION',
      summary: `${record.issue_code} escalated: ${cleanReason}`,
      eventKey: `MAINT:${record.id}:ESC:${Date.now()}`,
      priority: 'CRITICAL',
    });

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'MAINTENANCE_ESCALATED',
      entityType: 'maintenance',
      entityId: String(record.id),
      newValues: { reason: cleanReason },
    });

    return this.getCurrentDispatchOrThrow(record.id);
  }

  static async getOverdueDispatches(user, query = {}) {
    const role = String(user?.role || '').toUpperCase();
    if (!MANAGER_REVIEW_ROLES.has(role) && role !== 'OWNER') {
      throw new ForbiddenError('Unauthorized to view overdue maintenance dispatches.');
    }

    const sett = await pool.query(
      `SELECT setting_key, setting_value FROM system_settings
       WHERE setting_key IN ('maintenance_acceptance_overdue_minutes', 'maintenance_completion_overdue_hours')`
    );
    const cfg = {};
    for (const s of sett || []) cfg[s.setting_key] = parseInt(s.setting_value, 10);
    const acceptMins = cfg.maintenance_acceptance_overdue_minutes || 30;
    const compHours = cfg.maintenance_completion_overdue_hours || 24;

    let sql = `
      SELECT mr.id, mr.issue_code, mr.issue_title, mr.priority, mr.status, mr.property_id,
             p.name AS property_name, a.unit_number,
             md.id AS dispatch_id, md.technician_user_id, u.name AS technician_name,
             md.acceptance_status, md.execution_stage, md.created_at AS dispatched_at, md.escalated_at
      FROM maintenance_requests mr
      JOIN maintenance_dispatches md ON md.maintenance_id = mr.id AND md.is_current = TRUE
      JOIN properties p ON p.id = mr.property_id
      LEFT JOIN apartments a ON a.id = mr.apartment_id
      JOIN users u ON u.id = md.technician_user_id
      WHERE mr.status IN ('OPEN', 'IN_PROGRESS')
    `;
    const params = [];
    if (PROPERTY_SCOPED_ROLES.has(role) && user.propertyId) {
      sql += ' AND mr.property_id = ?';
      params.push(Number(user.propertyId));
    } else if (query.propertyId && query.propertyId !== 'all') {
      sql += ' AND mr.property_id = ?';
      params.push(Number(query.propertyId));
    }

    const rows = await pool.query(sql, params);
    const now = Date.now();
    return (rows || [])
      .map((r) => {
        const dispMs = new Date(r.dispatched_at).getTime();
        const minsElapsed = Math.round((now - dispMs) / 60000);
        const isUnacceptedOverdue = r.acceptance_status === 'PENDING_ACCEPTANCE' && minsElapsed >= acceptMins;
        const isExecutionOverdue = minsElapsed >= compHours * 60 && r.execution_stage !== 'COMPLETION_SUBMITTED';
        if (!isUnacceptedOverdue && !isExecutionOverdue) return null;
        return {
          ...r,
          minutesSinceDispatch: minsElapsed,
          overdueType: isUnacceptedOverdue ? 'UNACCEPTED_DISPATCH' : 'EXECUTION_OVERDUE',
        };
      })
      .filter(Boolean);
  }

  static async getExecutionTimeline(maintenanceId, user) {
    const record = await this.getWorkOrderOrThrow(maintenanceId, user);
    const [currentRows, historyRows, eventRows, geoRows, exRows, compRows] = await Promise.all([
      pool.query(
        `SELECT md.*, u.name AS technician_name, e.employee_code
         FROM maintenance_dispatches md
         JOIN users u ON u.id = md.technician_user_id
         LEFT JOIN employees e ON e.id = md.employee_id
         WHERE md.maintenance_id = ? AND md.is_current = TRUE LIMIT 1`,
        [record.id]
      ),
      pool.query(
        `SELECT mdh.*, u1.name AS previous_technician_name, u2.name AS new_technician_name, ua.name AS actor_name
         FROM maintenance_dispatch_history mdh
         LEFT JOIN users u1 ON u1.id = mdh.previous_technician_id
         LEFT JOIN users u2 ON u2.id = mdh.new_technician_id
         LEFT JOIN users ua ON ua.id = mdh.actor_user_id
         WHERE mdh.maintenance_id = ? ORDER BY mdh.created_at DESC, mdh.id DESC`,
        [record.id]
      ),
      pool.query(
        `SELECT mee.*, u.name AS actor_name
         FROM maintenance_execution_events mee
         LEFT JOIN users u ON u.id = mee.actor_user_id
         WHERE mee.maintenance_id = ? ORDER BY mee.created_at ASC, mee.id ASC`,
        [record.id]
      ),
      pool.query(
        `SELECT mge.*, u.name AS technician_name, ur.name AS reviewer_name
         FROM maintenance_geofence_exceptions mge
         LEFT JOIN users u ON u.id = mge.technician_user_id
         LEFT JOIN users ur ON ur.id = mge.reviewed_by_id
         WHERE mge.maintenance_id = ? ORDER BY mge.created_at DESC`,
        [record.id]
      ),
      pool.query(
        `SELECT mee.*, u.name AS requester_name, ur.name AS reviewer_name
         FROM maintenance_evidence_exemptions mee
         LEFT JOIN users u ON u.id = mee.requested_by_id
         LEFT JOIN users ur ON ur.id = mee.reviewed_by_id
         WHERE mee.maintenance_id = ? ORDER BY mee.created_at DESC`,
        [record.id]
      ),
      pool.query(
        `SELECT mcr.*, u.name AS submitted_by_name
         FROM maintenance_completion_reports mcr
         LEFT JOIN users u ON u.id = mcr.submitted_by_id
         WHERE mcr.maintenance_id = ? LIMIT 1`,
        [record.id]
      ),
    ]);

    return {
      currentDispatch: currentRows?.[0] || null,
      dispatchHistory: historyRows || [],
      executionEvents: eventRows || [],
      geofenceExceptions: geoRows || [],
      evidenceExemptions: exRows || [],
      completionReport: compRows?.[0] || null,
    };
  }
}

module.exports = DispatchExecutionService;
