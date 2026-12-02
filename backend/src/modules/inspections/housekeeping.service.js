const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const pool = require('../../db/pool');
const logger = require('../../utils/logger');
const AuditService = require('../../core/audit/audit.service');
const NotificationsService = require('../notifications/notifications.service');
const ChatService = require('../chat/chat.service');
const ChatRepository = require('../chat/chat.repository');
const MaintenanceService = require('../maintenance/maintenance.service');
const PrivateStorageService = require('../maintenance/privateStorage.service');
const {
  ValidationError,
  NotFoundError,
  ForbiddenError,
  ConflictError,
} = require('../../core/errors/apiError');

const SUPERVISOR_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];
const READ_ROLES = ['SUPER_ADMIN', 'OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER', 'RECEPTIONIST', 'STAFF'];

const HK_STORAGE_DIR = path.join(PrivateStorageService.STORAGE_ROOT || path.resolve(__dirname, '../../../storage/private'), 'housekeeping');
if (!fs.existsSync(HK_STORAGE_DIR)) {
  fs.mkdirSync(HK_STORAGE_DIR, { recursive: true });
}

function extractRows(res) {
  if (!res) return [];
  if (Array.isArray(res)) {
    if (Array.isArray(res[0])) return res[0];
    return res;
  }
  if (Array.isArray(res.rows)) return res.rows;
  return [];
}

function extractInsertId(res) {
  if (!res) return null;
  if (Array.isArray(res)) {
    if (Array.isArray(res[0]) && res[0][0]?.id) return res[0][0].id;
    if (res[0]?.id) return res[0].id;
    if (res[0]?.insertId) return res[0].insertId;
  }
  if (res.rows?.[0]?.id) return res.rows[0].id;
  if (res.insertId) return res.insertId;
  return null;
}

class HousekeepingService {
  static validatePropertyScope(user, propertyId) {
    if (!user) return true;
    const role = String(user.role || '').toUpperCase();
    if (['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(role)) {
      return true;
    }
    if (['MANAGER', 'OPERATIONS_MANAGER', 'STAFF', 'RECEPTIONIST'].includes(role)) {
      if (!user.propertyId) {
        throw new ForbiddenError('Access denied: User is not assigned to any property.');
      }
      if (propertyId && propertyId !== 'all' && parseInt(user.propertyId, 10) !== parseInt(propertyId, 10)) {
        throw new ForbiddenError('Access denied: You do not have authorization for this property.');
      }
    }
    return true;
  }

  static requireSupervisor(user, actionLabel = 'perform this housekeeping action') {
    const role = String(user?.role || '').toUpperCase();
    if (!SUPERVISOR_ROLES.includes(role)) {
      throw new ForbiddenError(`Access denied: Only authorized supervisors or managers may ${actionLabel}.`);
    }
  }

  static async getSetting(key, fallback) {
    try {
      const res = await pool.query('SELECT setting_value FROM system_settings WHERE setting_key = ? LIMIT 1', [key]);
      const rows = extractRows(res);
      if (rows.length > 0 && rows[0].setting_value !== null && rows[0].setting_value !== undefined) {
        return rows[0].setting_value;
      }
    } catch {
      // fallback
    }
    return fallback;
  }

  static async recordEvent(connOrPool, { taskId, actorUserId = null, actorRole = null, eventType, summary, metadata = null }) {
    const executor = connOrPool || pool;
    await executor.query(
      `INSERT INTO housekeeping_task_events (task_id, actor_user_id, actor_role, event_type, summary, metadata_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [taskId, actorUserId, actorRole, eventType, summary, metadata ? JSON.stringify(metadata) : null]
    );
  }

  static async notifyPropertyTeam({ propertyId, title, message, eventType, metadata = {}, targetUserIds = null }) {
    try {
      let recipientIds = Array.isArray(targetUserIds) ? targetUserIds.filter(Boolean) : [];
      if (recipientIds.length === 0) {
        const res = await pool.query(
          `SELECT id FROM users
           WHERE status = 'ACTIVE'
             AND (role IN ('ADMIN', 'SUPER_ADMIN') OR (role IN ('MANAGER', 'OPERATIONS_MANAGER') AND (property_id = ? OR property_id IS NULL)))`,
          [propertyId]
        );
        recipientIds = extractRows(res).map((r) => r.id);
      }
      const uniqueIds = [...new Set(recipientIds.map((id) => Number(id)).filter((id) => id > 0))];
      for (const uid of uniqueIds) {
        await NotificationsService.dispatchNotification({
          userId: uid,
          type: 'HOUSEKEEPING',
          title,
          message,
          metadata: { ...metadata, eventType, propertyId },
        }).catch(() => {});
      }

      if (ChatRepository.getOrCreateGeneralChannel && ChatService.postSystemEvent) {
        const channel = await ChatRepository.getOrCreateGeneralChannel(propertyId).catch(() => null);
        if (channel?.id) {
          await ChatService.postSystemEvent(channel.id, `[Housekeeping] ${title}: ${message}`, {
            eventType,
            propertyId,
            ...metadata,
          }).catch(() => {});
        }
      }
    } catch (err) {
      logger.warn('Housekeeping notification dispatch failed:', { error: err.message });
    }
  }

  static async instantiateChecklistForTask(conn, taskId, propertyId, category) {
    const propTplRes = await conn.query(
      `SELECT area_key, area_label, item_label, is_required, sort_order
       FROM housekeeping_checklist_templates
       WHERE is_active = TRUE AND property_id = ? AND category IN ('ALL', ?)
       ORDER BY sort_order ASC, id ASC`,
      [propertyId, category]
    );
    let items = extractRows(propTplRes);
    if (items.length === 0) {
      const globalTplRes = await conn.query(
        `SELECT area_key, area_label, item_label, is_required, sort_order
         FROM housekeeping_checklist_templates
         WHERE is_active = TRUE AND property_id IS NULL AND category IN ('ALL', ?)
         ORDER BY sort_order ASC, id ASC`,
        [category]
      );
      items = extractRows(globalTplRes);
    }

    for (const item of items) {
      await conn.query(
        `INSERT INTO housekeeping_task_checklist_items
         (task_id, area_key, area_label, item_label, is_required, is_completed, inspection_status, sort_order)
         VALUES (?, ?, ?, ?, ?, FALSE, 'PENDING', ?)`,
        [taskId, item.area_key, item.area_label, item.item_label, item.is_required !== false, item.sort_order || 0]
      );
    }
  }

  /**
   * Idempotent automatic turnover task creation on confirmed guest check-out.
   * Designed to be called inside checkOutReservation's transaction.
   */
  static async createTurnoverTaskOnCheckout(conn, { reservation, apartment, actor }) {
    if (!reservation || !apartment) return null;

    // Idempotency check inside transaction
    const existingRes = await conn.query(
      `SELECT id, task_code, status FROM housekeeping_tasks
       WHERE reservation_id = ? AND apartment_id = ? AND category = 'CHECKOUT_TURNOVER' AND status != 'CANCELLED'
       LIMIT 1`,
      [reservation.id, apartment.id]
    );
    const existing = extractRows(existingRes);
    if (existing.length > 0) {
      return { created: false, task: existing[0] };
    }

    const slaRaw = await this.getSetting('housekeeping_turnover_sla_minutes', '120');
    const slaMinutes = Math.max(30, parseInt(slaRaw, 10) || 120);
    const reqInspRaw = await this.getSetting('housekeeping_require_inspection', 'true');
    const requiresInspection = String(reqInspRaw).toLowerCase() !== 'false';

    const now = new Date();
    const expectedAt = new Date(now.getTime() + slaMinutes * 60 * 1000);
    const propCode = apartment.property_code || 'BFA';
    const taskCode = `HK-${propCode}-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`;

    const insertRes = await conn.query(
      `INSERT INTO housekeeping_tasks (
        task_code, property_id, apartment_id, reservation_id, guest_id, guest_name_snapshot,
        category, priority, status, checkout_at, expected_completion_at,
        instructions, requires_inspection, created_by_id
      ) VALUES (?, ?, ?, ?, ?, ?, 'CHECKOUT_TURNOVER', 'HIGH', 'UNASSIGNED', ?, ?, ?, ?, ?) RETURNING id`,
      [
        taskCode,
        reservation.property_id,
        apartment.id,
        reservation.id,
        reservation.guest_id || null,
        reservation.tenant_name || null,
        now,
        expectedAt,
        `Checkout turnover for Unit ${apartment.unit_number} (${apartment.unit_name || 'Apartment'}) following reservation #${reservation.reservation_code}.`,
        requiresInspection,
        actor?.id || null,
      ]
    );
    const taskId = extractInsertId(insertRes);

    await this.instantiateChecklistForTask(conn, taskId, reservation.property_id, 'CHECKOUT_TURNOVER');
    await this.recordEvent(conn, {
      taskId,
      actorUserId: actor?.id || null,
      actorRole: actor?.role || 'SYSTEM',
      eventType: 'TURNOVER_CREATED_ON_CHECKOUT',
      summary: `Automatic turnover task ${taskCode} created after check-out of reservation #${reservation.reservation_code}.`,
      metadata: {
        reservationId: reservation.id,
        reservationCode: reservation.reservation_code,
        apartmentId: apartment.id,
        unitNumber: apartment.unit_number,
        expectedCompletionAt: expectedAt.toISOString(),
      },
    });

    return {
      created: true,
      task: {
        id: taskId,
        task_code: taskCode,
        property_id: reservation.property_id,
        apartment_id: apartment.id,
        unit_number: apartment.unit_number,
        reservation_code: reservation.reservation_code,
        expected_completion_at: expectedAt,
      },
    };
  }

  /**
   * List housekeeping tasks with property scoping & filters
   */
  static async listTasks(filters = {}, user = null) {
    const role = String(user?.role || '').toUpperCase();
    const params = [];
    const where = ['1=1'];

    if (!['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(role)) {
      if (!user?.propertyId) {
        throw new ForbiddenError('Access denied: User is not assigned to any property.');
      }
      where.push('t.property_id = ?');
      params.push(parseInt(user.propertyId, 10));
    } else if (filters.propertyId && filters.propertyId !== 'all') {
      where.push('t.property_id = ?');
      params.push(parseInt(filters.propertyId, 10));
    }

    if (filters.status && filters.status !== 'ALL') {
      if (filters.status === 'OVERDUE') {
        where.push("t.expected_completion_at < NOW() AND t.status NOT IN ('COMPLETED', 'CANCELLED')");
      } else if (filters.status === 'FAILED_OR_RECLEAN') {
        where.push("t.status IN ('INSPECTION_FAILED', 'RECLEAN_REQUIRED')");
      } else {
        where.push('t.status = ?');
        params.push(String(filters.status).toUpperCase());
      }
    }

    if (filters.category && filters.category !== 'ALL') {
      where.push('t.category = ?');
      params.push(String(filters.category).toUpperCase());
    }

    if (filters.apartmentId) {
      where.push('t.apartment_id = ?');
      params.push(parseInt(filters.apartmentId, 10));
    }

    if (filters.assignedToMe === true || filters.assignedToMe === 'true') {
      where.push('t.assigned_user_id = ?');
      params.push(user.id);
    }

    if (filters.search) {
      const q = `%${String(filters.search).trim()}%`;
      where.push('(t.task_code ILIKE ? OR a.unit_number ILIKE ? OR a.unit_name ILIKE ? OR COALESCE(t.guest_name_snapshot, \'\') ILIKE ?)');
      params.push(q, q, q, q);
    }

    const res = await pool.query(
      `SELECT t.*,
              p.name AS property_name, p.code AS property_code,
              a.unit_number, a.unit_name, a.status AS apartment_status, a.housekeeping_status, a.maintenance_status,
              u.name AS assigned_staff_name, u.email AS assigned_staff_email,
              e.employee_code AS assigned_employee_code, e.full_name AS assigned_employee_name,
              r.reservation_code,
              m.issue_code AS maintenance_issue_code, m.status AS maintenance_request_status, m.priority AS maintenance_priority,
              (t.expected_completion_at IS NOT NULL AND t.expected_completion_at < NOW() AND t.status NOT IN ('COMPLETED', 'CANCELLED')) AS is_overdue
       FROM housekeeping_tasks t
       JOIN properties p ON p.id = t.property_id
       JOIN apartments a ON a.id = t.apartment_id
       LEFT JOIN users u ON u.id = t.assigned_user_id
       LEFT JOIN employees e ON e.id = t.assigned_employee_id
       LEFT JOIN reservations r ON r.id = t.reservation_id
       LEFT JOIN maintenance_requests m ON m.id = t.linked_maintenance_id
       WHERE ${where.join(' AND ')}
       ORDER BY
         CASE WHEN t.expected_completion_at < NOW() AND t.status NOT IN ('COMPLETED', 'CANCELLED') THEN 0 ELSE 1 END,
         CASE t.priority WHEN 'URGENT' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'NORMAL' THEN 2 ELSE 3 END,
         t.created_at DESC`,
      params
    );

    return extractRows(res);
  }

  /**
   * Full task detail including checklist, evidence, exemptions, inspection, maintenance & events
   */
  static async getTaskDetail(taskId, user = null) {
    const res = await pool.query(
      `SELECT t.*,
              p.name AS property_name, p.code AS property_code,
              a.unit_number, a.unit_name, a.status AS apartment_status, a.housekeeping_status, a.maintenance_status,
              u.name AS assigned_staff_name, u.email AS assigned_staff_email,
              e.employee_code AS assigned_employee_code, e.full_name AS assigned_employee_name,
              r.reservation_code, r.check_in_date, r.check_out_date,
              m.issue_code AS maintenance_issue_code, m.issue_title AS maintenance_issue_title,
              m.status AS maintenance_request_status, m.priority AS maintenance_priority, m.blocking_unit AS maintenance_blocking_unit
       FROM housekeeping_tasks t
       JOIN properties p ON p.id = t.property_id
       JOIN apartments a ON a.id = t.apartment_id
       LEFT JOIN users u ON u.id = t.assigned_user_id
       LEFT JOIN employees e ON e.id = t.assigned_employee_id
       LEFT JOIN reservations r ON r.id = t.reservation_id
       LEFT JOIN maintenance_requests m ON m.id = t.linked_maintenance_id
       WHERE t.id = ?
       LIMIT 1`,
      [taskId]
    );
    const rows = extractRows(res);
    if (rows.length === 0) {
      throw new NotFoundError(`Housekeeping task #${taskId} not found.`);
    }
    const task = rows[0];
    this.validatePropertyScope(user, task.property_id);

    const [itemsRes, evRes, exRes, eventsRes, inspRes] = await Promise.all([
      pool.query('SELECT * FROM housekeeping_task_checklist_items WHERE task_id = ? ORDER BY sort_order ASC, id ASC', [taskId]),
      pool.query(
        `SELECT ev.id, ev.task_id, ev.evidence_stage, ev.original_filename, ev.mime_type, ev.file_size_bytes, ev.caption, ev.uploaded_by_id, ev.uploaded_at, u.name AS uploaded_by_name
         FROM housekeeping_task_evidence ev
         LEFT JOIN users u ON u.id = ev.uploaded_by_id
         WHERE ev.task_id = ? ORDER BY ev.uploaded_at ASC`,
        [taskId]
      ),
      pool.query(
        `SELECT ex.*, u_req.name AS requested_by_name, u_rev.name AS reviewed_by_name
         FROM housekeeping_evidence_exemptions ex
         LEFT JOIN users u_req ON u_req.id = ex.requested_by_id
         LEFT JOIN users u_rev ON u_rev.id = ex.reviewed_by_id
         WHERE ex.task_id = ? ORDER BY ex.created_at DESC`,
        [taskId]
      ),
      pool.query(
        `SELECT e.*, u.name AS actor_name
         FROM housekeeping_task_events e
         LEFT JOIN users u ON u.id = e.actor_user_id
         WHERE e.task_id = ? ORDER BY e.created_at ASC, e.id ASC`,
        [taskId]
      ),
      task.latest_inspection_id
        ? pool.query(
            `SELECT i.*, u.name AS inspector_name FROM inspections i LEFT JOIN users u ON u.id = i.inspector_id WHERE i.id = ?`,
            [task.latest_inspection_id]
          )
        : Promise.resolve([]),
    ]);

    return {
      ...task,
      is_overdue: Boolean(task.expected_completion_at && new Date(task.expected_completion_at) < new Date() && !['COMPLETED', 'CANCELLED'].includes(task.status)),
      checklist: extractRows(itemsRes),
      evidence: extractRows(evRes),
      exemptions: extractRows(exRes),
      events: extractRows(eventsRes),
      latestInspection: extractRows(inspRes)[0] || null,
    };
  }

  /**
   * Manual task creation (Stayover, Deep Cleaning, Corrective Cleaning, etc.)
   */
  static async createTask(data, user, req = null) {
    this.requireSupervisor(user, 'create housekeeping tasks');

    const propertyId = parseInt(data.property_id, 10);
    const apartmentId = parseInt(data.apartment_id, 10);
    if (!propertyId || !apartmentId) {
      throw new ValidationError('property_id and apartment_id are required.');
    }
    this.validatePropertyScope(user, propertyId);

    const aptRes = await pool.query(
      `SELECT a.*, p.code AS property_code FROM apartments a JOIN properties p ON p.id = a.property_id WHERE a.id = ? LIMIT 1`,
      [apartmentId]
    );
    const apt = extractRows(aptRes)[0];
    if (!apt) throw new NotFoundError(`Apartment #${apartmentId} not found.`);
    if (parseInt(apt.property_id, 10) !== propertyId) {
      throw new ValidationError('Selected apartment does not belong to the specified property.');
    }

    const validCategories = ['CHECKOUT_TURNOVER', 'STAYOVER_SERVICE', 'DEEP_CLEANING', 'CORRECTIVE_CLEANING'];
    const category = String(data.category || 'DEEP_CLEANING').toUpperCase();
    if (!validCategories.includes(category)) {
      throw new ValidationError(`Invalid category '${category}'.`);
    }

    const validPriorities = ['LOW', 'NORMAL', 'HIGH', 'URGENT'];
    const priority = String(data.priority || 'NORMAL').toUpperCase();
    if (!validPriorities.includes(priority)) {
      throw new ValidationError(`Invalid priority '${priority}'.`);
    }

    const slaRaw = await this.getSetting('housekeeping_turnover_sla_minutes', '120');
    const slaMinutes = Math.max(30, parseInt(slaRaw, 10) || 120);
    const expectedAt = data.expected_completion_at ? new Date(data.expected_completion_at) : new Date(Date.now() + slaMinutes * 60 * 1000);
    const requiresInspection = data.requires_inspection !== undefined ? Boolean(data.requires_inspection) : category !== 'STAYOVER_SERVICE';
    const taskCode = `HK-${apt.property_code || 'BFA'}-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`;

    const taskId = await pool.withTransaction(async (conn) => {
      const insRes = await conn.query(
        `INSERT INTO housekeeping_tasks (
          task_code, property_id, apartment_id, reservation_id, category, priority, status,
          expected_completion_at, instructions, requires_inspection, created_by_id
        ) VALUES (?, ?, ?, ?, ?, ?, 'UNASSIGNED', ?, ?, ?, ?) RETURNING id`,
        [
          taskCode,
          propertyId,
          apartmentId,
          data.reservation_id ? parseInt(data.reservation_id, 10) : null,
          category,
          priority,
          expectedAt,
          data.instructions ? String(data.instructions).trim() : null,
          requiresInspection,
          user.id,
        ]
      );
      const newId = extractInsertId(insRes);
      await this.instantiateChecklistForTask(conn, newId, propertyId, category);

      if (category !== 'STAYOVER_SERVICE' && !['OCCUPIED', 'MAINTENANCE'].includes(apt.status)) {
        await conn.query(
          "UPDATE apartments SET status = 'DIRTY', housekeeping_status = 'DIRTY', updated_by = ?, updated_at = NOW() WHERE id = ?",
          [user.id, apartmentId]
        );
      }

      await this.recordEvent(conn, {
        taskId: newId,
        actorUserId: user.id,
        actorRole: user.role,
        eventType: 'TASK_CREATED',
        summary: `${category} task ${taskCode} created for Unit ${apt.unit_number}.`,
        metadata: { category, priority },
      });

      return newId;
    });

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'HOUSEKEEPING_TASK_CREATED',
      entityType: 'housekeeping_task',
      entityId: String(taskId),
      newValues: { taskCode, propertyId, apartmentId, category, priority },
    }).catch(() => {});

    return this.getTaskDetail(taskId, user);
  }

  /**
   * Workforce-integrated eligible attendants lookup (reuses employees, roster, attendance, workload)
   */
  static async getEligibleAttendants(propertyId, user) {
    this.requireSupervisor(user, 'view eligible housekeeping attendants');
    const propId = parseInt(propertyId, 10);
    if (!propId) throw new ValidationError('propertyId is required.');
    this.validatePropertyScope(user, propId);

    const todayStr = new Date().toISOString().slice(0, 10);

    const staffRes = await pool.query(
      `SELECT u.id AS user_id, u.name, u.email, u.role, u.status AS user_status, u.property_id,
              e.id AS employee_id, e.employee_code, e.full_name AS employee_name, e.job_title, e.employment_status
       FROM users u
       LEFT JOIN employees e ON e.user_id = u.id
       WHERE u.role IN ('STAFF', 'MANAGER', 'OPERATIONS_MANAGER')
         AND u.status = 'ACTIVE'
         AND (u.property_id = ? OR u.property_id IS NULL OR EXISTS (
           SELECT 1 FROM roster_property_assignments rpa
           WHERE rpa.staff_user_id = u.id AND rpa.property_id = ? AND rpa.status = 'ACTIVE'
             AND rpa.start_date <= ? AND rpa.end_date >= ?
         ))
       ORDER BY u.name ASC`,
      [propId, propId, todayStr, todayStr]
    );
    const candidates = extractRows(staffRes);

    const [attRes, shiftRes, workloadRes] = await Promise.all([
      pool.query(
        `SELECT employee_id, clock_in_time, clock_out_time, requires_review
         FROM attendance_records
         WHERE work_date = CURRENT_DATE AND clock_out_time IS NULL`
      ),
      pool.query(
        `SELECT employee_id, shift_name, start_time, end_time, status
         FROM workforce_shifts
         WHERE shift_date = CURRENT_DATE AND property_id = ? AND status IN ('SCHEDULED', 'IN_PROGRESS')`,
        [propId]
      ).catch(() => []),
      pool.query(
        `SELECT assigned_user_id, COUNT(*)::int AS active_count
         FROM housekeeping_tasks
         WHERE status IN ('ASSIGNED', 'ACCEPTED', 'IN_PROGRESS', 'RECLEAN_REQUIRED', 'INSPECTION_FAILED')
         GROUP BY assigned_user_id`
      ),
    ]);

    const attByEmp = new Map(extractRows(attRes).map((a) => [Number(a.employee_id), a]));
    const shiftByEmp = new Map(extractRows(shiftRes).map((s) => [Number(s.employee_id), s]));
    const workloadByUser = new Map(extractRows(workloadRes).map((w) => [Number(w.assigned_user_id), Number(w.active_count)]));

    return candidates.map((c) => {
      const hasEmployee = Boolean(c.employee_id);
      const empActive = c.employment_status === 'ACTIVE';
      const att = hasEmployee ? attByEmp.get(Number(c.employee_id)) : null;
      const shift = hasEmployee ? shiftByEmp.get(Number(c.employee_id)) : null;
      const activeWorkload = workloadByUser.get(Number(c.user_id)) || 0;

      let canAssign = false;
      let eligibilityStatus = 'NOT_ELIGIBLE';
      let eligibilityReason = 'INACTIVE_OR_UNAVAILABLE';

      if (!hasEmployee) {
        eligibilityReason = 'NO_EMPLOYEE_RECORD';
      } else if (!empActive) {
        eligibilityReason = 'EMPLOYEE_NOT_ACTIVE';
      } else if (att && (att.requires_review === true || att.requires_review === 1)) {
        canAssign = true;
        eligibilityStatus = 'ATTENDANCE_UNDER_REVIEW';
        eligibilityReason = 'ON_DUTY_ATTENDANCE_REVIEW';
      } else if (att) {
        canAssign = true;
        eligibilityStatus = 'VERIFIED_ON_DUTY';
        eligibilityReason = 'ELIGIBLE';
      } else if (shift) {
        canAssign = true;
        eligibilityStatus = 'SCHEDULED';
        eligibilityReason = 'ELIGIBLE_SCHEDULED';
      } else {
        eligibilityReason = 'NOT_ON_DUTY_OR_SCHEDULED';
      }

      return {
        userId: c.user_id,
        name: c.name,
        email: c.email,
        role: c.role,
        employeeId: c.employee_id || null,
        employeeCode: c.employee_code || null,
        jobTitle: c.job_title || null,
        activeWorkload,
        canAssign,
        eligibilityStatus,
        eligibilityReason,
      };
    });
  }

  /**
   * Assign or reassign a housekeeping task respecting identity mapping & workforce eligibility
   */
  static async assignTask(taskId, { staffUserId, priority, instructions, expectedCompletionAt }, user, req = null) {
    this.requireSupervisor(user, 'assign housekeeping tasks');
    const targetUserId = parseInt(staffUserId, 10);
    if (!targetUserId) throw new ValidationError('staffUserId is required.');

    const task = await this.getTaskDetail(taskId, user);
    if (['COMPLETED', 'CANCELLED'].includes(task.status)) {
      throw new ConflictError(`Cannot assign a ${task.status} housekeeping task.`);
    }

    // Verify user <-> employee mapping & eligibility
    const eligibleList = await this.getEligibleAttendants(task.property_id, user);
    const candidate = eligibleList.find((c) => Number(c.userId) === targetUserId);
    if (!candidate) {
      throw new ForbiddenError('Target staff member is not authorized or scoped to this property.');
    }
    if (!candidate.employeeId) {
      throw new ValidationError(`Cannot assign '${candidate.name}': No linked employee record (users.id and employees.id must be explicitly mapped).`);
    }
    if (!candidate.canAssign) {
      throw new ValidationError(`Cannot assign '${candidate.name}': ${candidate.eligibilityReason}. Employee must be active and scheduled or clocked on duty.`);
    }

    const nextPriority = priority ? String(priority).toUpperCase() : task.priority;
    const isReassign = Boolean(task.assigned_user_id && Number(task.assigned_user_id) !== targetUserId);

    await pool.withTransaction(async (conn) => {
      await conn.query(
        `UPDATE housekeeping_tasks
         SET assigned_user_id = ?,
             assigned_employee_id = ?,
             assigned_by_id = ?,
             assigned_at = NOW(),
             priority = ?,
             instructions = COALESCE(?, instructions),
             expected_completion_at = COALESCE(?, expected_completion_at),
             status = CASE WHEN status IN ('UNASSIGNED', 'ASSIGNED', 'ACCEPTED') THEN 'ASSIGNED' ELSE status END,
             updated_at = NOW()
         WHERE id = ?`,
        [
          targetUserId,
          candidate.employeeId,
          user.id,
          nextPriority,
          instructions !== undefined ? instructions : null,
          expectedCompletionAt ? new Date(expectedCompletionAt) : null,
          taskId,
        ]
      );

      await this.recordEvent(conn, {
        taskId,
        actorUserId: user.id,
        actorRole: user.role,
        eventType: isReassign ? 'TASK_REASSIGNED' : 'TASK_ASSIGNED',
        summary: `${isReassign ? 'Reassigned' : 'Assigned'} ${task.task_code} to ${candidate.name} (${candidate.employeeCode}).`,
        metadata: { assignedUserId: targetUserId, assignedEmployeeId: candidate.employeeId, priority: nextPriority },
      });
    });

    await this.notifyPropertyTeam({
      propertyId: task.property_id,
      title: `Housekeeping Task ${isReassign ? 'Reassigned' : 'Assigned'}: Unit ${task.unit_number}`,
      message: `${task.task_code} (${task.category}) assigned to ${candidate.name}.`,
      eventType: isReassign ? 'TASK_REASSIGNED' : 'TASK_ASSIGNED',
      metadata: { taskId, taskCode: task.task_code, apartmentId: task.apartment_id },
      targetUserIds: [targetUserId],
    });

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: isReassign ? 'HOUSEKEEPING_TASK_REASSIGNED' : 'HOUSEKEEPING_TASK_ASSIGNED',
      entityType: 'housekeeping_task',
      entityId: String(taskId),
      newValues: { assignedUserId: targetUserId, assignedEmployeeId: candidate.employeeId },
    }).catch(() => {});

    return this.getTaskDetail(taskId, user);
  }

  /**
   * Attendant accepts assigned task
   */
  static async acceptTask(taskId, user, req = null) {
    const task = await this.getTaskDetail(taskId, user);
    if (Number(task.assigned_user_id) !== Number(user.id)) {
      throw new ForbiddenError('Access denied: Only the assigned attendant can accept this housekeeping task.');
    }
    if (task.status !== 'ASSIGNED') {
      throw new ConflictError(`Cannot accept task in '${task.status}' state.`);
    }

    // Verify employee record still active & linked to user.id
    const empRes = await pool.query('SELECT id, employment_status FROM employees WHERE user_id = ? LIMIT 1', [user.id]);
    const emp = extractRows(empRes)[0];
    if (!emp || emp.employment_status !== 'ACTIVE' || Number(emp.id) !== Number(task.assigned_employee_id)) {
      throw new ForbiddenError('Employee identity mismatch or inactive employee record.');
    }

    await pool.withTransaction(async (conn) => {
      await conn.query("UPDATE housekeeping_tasks SET status = 'ACCEPTED', accepted_at = NOW(), updated_at = NOW() WHERE id = ?", [taskId]);
      await this.recordEvent(conn, {
        taskId,
        actorUserId: user.id,
        actorRole: user.role,
        eventType: 'TASK_ACCEPTED',
        summary: `${user.name || 'Attendant'} accepted ${task.task_code}.`,
      });
    });

    await this.notifyPropertyTeam({
      propertyId: task.property_id,
      title: `Housekeeping Accepted: Unit ${task.unit_number}`,
      message: `${user.name || 'Attendant'} accepted ${task.task_code}.`,
      eventType: 'TASK_ACCEPTED',
      metadata: { taskId, taskCode: task.task_code },
    });

    return this.getTaskDetail(taskId, user);
  }

  /**
   * Attendant starts cleaning (transitions apartment to CLEANING / CLEANING_IN_PROGRESS)
   */
  static async startCleaning(taskId, user, req = null) {
    const task = await this.getTaskDetail(taskId, user);
    const role = String(user.role || '').toUpperCase();
    const isSupervisor = SUPERVISOR_ROLES.includes(role);
    if (!isSupervisor && Number(task.assigned_user_id) !== Number(user.id)) {
      throw new ForbiddenError('Access denied: Only the assigned attendant or supervisor can start cleaning.');
    }
    const allowedStart = isSupervisor
      ? ['UNASSIGNED', 'ASSIGNED', 'ACCEPTED', 'RECLEAN_REQUIRED', 'INSPECTION_FAILED']
      : ['ASSIGNED', 'ACCEPTED', 'RECLEAN_REQUIRED', 'INSPECTION_FAILED'];
    if (!allowedStart.includes(task.status)) {
      throw new ConflictError(`Cannot start cleaning from '${task.status}' state.`);
    }

    const isReclean = ['RECLEAN_REQUIRED', 'INSPECTION_FAILED'].includes(task.status);

    await pool.withTransaction(async (conn) => {
      await conn.query(
        `UPDATE housekeeping_tasks
         SET status = 'IN_PROGRESS',
             accepted_at = COALESCE(accepted_at, NOW()),
             started_at = COALESCE(started_at, NOW()),
             updated_at = NOW()
         WHERE id = ?`,
        [taskId]
      );

      // Update apartment housekeeping_status (and status if not OCCUPIED/MAINTENANCE)
      await conn.query(
        `UPDATE apartments
         SET housekeeping_status = 'CLEANING_IN_PROGRESS',
             status = CASE WHEN status IN ('OCCUPIED', 'MAINTENANCE', 'BLOCKED', 'OUT_OF_SERVICE') THEN status ELSE 'CLEANING' END,
             updated_by = ?,
             updated_at = NOW()
         WHERE id = ?`,
        [user.id, task.apartment_id]
      );

      await this.recordEvent(conn, {
        taskId,
        actorUserId: user.id,
        actorRole: user.role,
        eventType: isReclean ? 'RECLEAN_STARTED' : 'CLEANING_STARTED',
        summary: `${user.name || 'Attendant'} started ${isReclean ? 're-cleaning' : 'cleaning'} Unit ${task.unit_number}.`,
      });
    });

    await this.notifyPropertyTeam({
      propertyId: task.property_id,
      title: `Cleaning Started: Unit ${task.unit_number}`,
      message: `${user.name || 'Attendant'} started ${isReclean ? 're-clean' : 'cleaning'} (${task.task_code}).`,
      eventType: isReclean ? 'RECLEAN_STARTED' : 'CLEANING_STARTED',
      metadata: { taskId, taskCode: task.task_code, apartmentId: task.apartment_id },
    });

    return this.getTaskDetail(taskId, user);
  }

  /**
   * Update individual checklist item
   */
  static async updateChecklistItem(taskId, itemId, { isCompleted }, user) {
    const task = await this.getTaskDetail(taskId, user);
    const role = String(user.role || '').toUpperCase();
    if (!SUPERVISOR_ROLES.includes(role) && Number(task.assigned_user_id) !== Number(user.id)) {
      throw new ForbiddenError('Access denied: Only the assigned attendant or supervisor can update checklist items.');
    }
    if (!['IN_PROGRESS', 'RECLEAN_REQUIRED', 'INSPECTION_FAILED'].includes(task.status)) {
      throw new ConflictError(`Checklist items can only be updated while cleaning is in progress (current: ${task.status}).`);
    }

    const done = Boolean(isCompleted);
    await pool.query(
      `UPDATE housekeeping_task_checklist_items
       SET is_completed = ?,
           completed_by_id = ?,
           completed_at = ?
       WHERE id = ? AND task_id = ?`,
      [done, done ? user.id : null, done ? new Date() : null, itemId, taskId]
    );

    return this.getTaskDetail(taskId, user);
  }

  /**
   * Record progress notes, missing supplies, or access issues
   */
  static async recordProgress(taskId, { attendantNotes, missingSuppliesNote, accessIssueNote }, user) {
    const task = await this.getTaskDetail(taskId, user);
    const role = String(user.role || '').toUpperCase();
    if (!SUPERVISOR_ROLES.includes(role) && Number(task.assigned_user_id) !== Number(user.id)) {
      throw new ForbiddenError('Access denied: Only the assigned attendant or supervisor can record progress.');
    }

    await pool.withTransaction(async (conn) => {
      await conn.query(
        `UPDATE housekeeping_tasks
         SET attendant_notes = COALESCE(?, attendant_notes),
             missing_supplies_note = COALESCE(?, missing_supplies_note),
             access_issue_note = COALESCE(?, access_issue_note),
             updated_at = NOW()
         WHERE id = ?`,
        [
          attendantNotes !== undefined ? attendantNotes : null,
          missingSuppliesNote !== undefined ? missingSuppliesNote : null,
          accessIssueNote !== undefined ? accessIssueNote : null,
          taskId,
        ]
      );

      const parts = [];
      if (attendantNotes) parts.push(`Note: ${attendantNotes}`);
      if (missingSuppliesNote) parts.push(`Missing Supplies: ${missingSuppliesNote}`);
      if (accessIssueNote) parts.push(`Access Issue: ${accessIssueNote}`);

      await this.recordEvent(conn, {
        taskId,
        actorUserId: user.id,
        actorRole: user.role,
        eventType: (missingSuppliesNote || accessIssueNote) ? 'SUPPLIES_OR_ACCESS_REPORTED' : 'PROGRESS_UPDATED',
        summary: parts.join(' | ') || 'Cleaning progress updated.',
      });
    });

    return this.getTaskDetail(taskId, user);
  }

  /**
   * Upload before/after/defect evidence using PrivateStorageService magic-byte validation
   */
  static async uploadEvidence(taskId, file, { evidenceStage = 'AFTER', caption = null } = {}, user) {
    const task = await this.getTaskDetail(taskId, user);
    const role = String(user.role || '').toUpperCase();
    if (!SUPERVISOR_ROLES.includes(role) && Number(task.assigned_user_id) !== Number(user.id)) {
      throw new ForbiddenError('Access denied: Only the assigned attendant or supervisor can upload evidence.');
    }
    if (!file || !file.buffer) {
      throw new ValidationError('An image file is required.');
    }

    const stage = String(evidenceStage || 'AFTER').toUpperCase();
    if (!['BEFORE', 'AFTER', 'DEFECT', 'INSPECTION'].includes(stage)) {
      throw new ValidationError('Invalid evidenceStage. Allowed: BEFORE, AFTER, DEFECT, INSPECTION.');
    }

    // Reuse Stage 2.5B magic-byte & size validation (JPEG/PNG/WebP, max 10 MB)
    const validation = PrivateStorageService.validateMagicBytesAndSize
      ? PrivateStorageService.validateMagicBytesAndSize(file.buffer, file.originalname, file.mimetype)
      : (() => {
          if (file.buffer.length > 10 * 1024 * 1024) throw new ValidationError('File exceeds 10 MB limit.');
          const b = file.buffer;
          const isPng = b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
          const isJpg = b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
          const isWebp = b.slice(0, 4).toString('ascii') === 'RIFF' && b.slice(8, 12).toString('ascii') === 'WEBP';
          if (!isPng && !isJpg && !isWebp) {
            throw new ValidationError('Invalid file content: Only genuine JPEG, PNG, or WebP images are permitted.');
          }
          return {
            mimeType: isPng ? 'image/png' : isJpg ? 'image/jpeg' : 'image/webp',
            extension: isPng ? 'png' : isJpg ? 'jpg' : 'webp',
          };
        })();

    const hash = crypto.createHash('sha256').update(file.buffer).digest('hex');
    const ext = validation.extension || 'jpg';
    const storedName = `hk_${taskId}_${stage.toLowerCase()}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`;
    const propDir = path.join(HK_STORAGE_DIR, `prop_${task.property_id}`);
    if (!fs.existsSync(propDir)) fs.mkdirSync(propDir, { recursive: true });
    const absPath = path.join(propDir, storedName);
    const relPath = path.join('housekeeping', `prop_${task.property_id}`, storedName);

    fs.writeFileSync(absPath, file.buffer);

    const insRes = await pool.query(
      `INSERT INTO housekeeping_task_evidence
       (task_id, property_id, apartment_id, evidence_stage, original_filename, stored_filename, storage_relative_path, mime_type, file_size_bytes, sha256_hash, caption, uploaded_by_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      [
        taskId,
        task.property_id,
        task.apartment_id,
        stage,
        file.originalname || storedName,
        storedName,
        relPath,
        validation.mimeType || file.mimetype || 'image/jpeg',
        file.buffer.length,
        hash,
        caption || null,
        user.id,
      ]
    );
    const evId = extractInsertId(insRes);

    await this.recordEvent(pool, {
      taskId,
      actorUserId: user.id,
      actorRole: user.role,
      eventType: 'EVIDENCE_UPLOADED',
      summary: `Uploaded ${stage} evidence photo (${file.originalname || storedName}).`,
      metadata: { evidenceId: evId, stage },
    });

    return this.getTaskDetail(taskId, user);
  }

  /**
   * Stream private housekeeping evidence (authenticated & property-scoped)
   */
  static async getEvidenceStreamInfo(taskId, evidenceId, user) {
    const task = await this.getTaskDetail(taskId, user);
    const res = await pool.query('SELECT * FROM housekeeping_task_evidence WHERE id = ? AND task_id = ? LIMIT 1', [evidenceId, taskId]);
    const ev = extractRows(res)[0];
    if (!ev) throw new NotFoundError('Evidence attachment not found.');
    const absPath = path.join(PrivateStorageService.STORAGE_ROOT || path.resolve(__dirname, '../../../storage/private'), ev.storage_relative_path);
    if (!fs.existsSync(absPath)) {
      throw new NotFoundError('Evidence file not found on private storage.');
    }
    return { ev, absPath, task };
  }

  /**
   * Auditable Evidence Exemption Request & Review
   */
  static async submitEvidenceExemption(taskId, { reason }, user) {
    const task = await this.getTaskDetail(taskId, user);
    if (Number(task.assigned_user_id) !== Number(user.id) && !SUPERVISOR_ROLES.includes(String(user.role || '').toUpperCase())) {
      throw new ForbiddenError('Only the assigned attendant can request an evidence exemption.');
    }
    const cleanReason = String(reason || '').trim();
    if (cleanReason.length < 5) throw new ValidationError('A clear reason (at least 5 characters) is required for an evidence exemption.');

    const res = await pool.query(
      `INSERT INTO housekeeping_evidence_exemptions (task_id, requested_by_id, reason, status)
       VALUES (?, ?, ?, 'PENDING') RETURNING id`,
      [taskId, user.id, cleanReason]
    );
    const exId = extractInsertId(res);

    await this.recordEvent(pool, {
      taskId,
      actorUserId: user.id,
      actorRole: user.role,
      eventType: 'EVIDENCE_EXEMPTION_REQUESTED',
      summary: `Evidence exemption requested: ${cleanReason}`,
      metadata: { exemptionId: exId },
    });

    return this.getTaskDetail(taskId, user);
  }

  static async reviewEvidenceExemption(taskId, exemptionId, { decision, reviewNotes }, user) {
    this.requireSupervisor(user, 'review housekeeping evidence exemptions');
    const task = await this.getTaskDetail(taskId, user);

    const exRes = await pool.query('SELECT * FROM housekeeping_evidence_exemptions WHERE id = ? AND task_id = ? LIMIT 1', [exemptionId, taskId]);
    const ex = extractRows(exRes)[0];
    if (!ex) throw new NotFoundError('Evidence exemption request not found.');
    if (Number(ex.requested_by_id) === Number(user.id)) {
      throw new ForbiddenError('Separation of duties: You cannot approve your own evidence exemption request.');
    }
    const normDecision = String(decision || '').toUpperCase();
    if (!['APPROVED', 'REJECTED'].includes(normDecision)) {
      throw new ValidationError('Decision must be APPROVED or REJECTED.');
    }

    await pool.withTransaction(async (conn) => {
      await conn.query(
        `UPDATE housekeeping_evidence_exemptions
         SET status = ?, reviewed_by_id = ?, review_notes = ?, reviewed_at = NOW()
         WHERE id = ?`,
        [normDecision, user.id, reviewNotes || null, exemptionId]
      );
      if (normDecision === 'APPROVED') {
        await conn.query('UPDATE housekeeping_tasks SET evidence_exempt = TRUE, updated_at = NOW() WHERE id = ?', [taskId]);
      }
      await this.recordEvent(conn, {
        taskId,
        actorUserId: user.id,
        actorRole: user.role,
        eventType: `EVIDENCE_EXEMPTION_${normDecision}`,
        summary: `Evidence exemption ${normDecision.toLowerCase()} by ${user.name || 'Supervisor'}.`,
        metadata: { exemptionId, reviewNotes },
      });
    });

    return this.getTaskDetail(taskId, user);
  }

  /**
   * Attendant submits completed cleaning for supervisor inspection
   */
  static async submitForInspection(taskId, { notes } = {}, user, req = null) {
    const task = await this.getTaskDetail(taskId, user);
    const role = String(user.role || '').toUpperCase();
    if (!SUPERVISOR_ROLES.includes(role) && Number(task.assigned_user_id) !== Number(user.id)) {
      throw new ForbiddenError('Access denied: Only the assigned attendant can submit this task for inspection.');
    }
    if (task.status !== 'IN_PROGRESS') {
      throw new ConflictError(`Task must be IN_PROGRESS to submit for inspection (current: ${task.status}).`);
    }

    // 1. Validate required checklist items
    const incompleteRequired = (task.checklist || []).filter((i) => i.is_required && !i.is_completed);
    if (incompleteRequired.length > 0) {
      throw new ValidationError(`Complete all required checklist items before submitting (${incompleteRequired.length} remaining).`);
    }

    // 2. Validate evidence or approved exemption if required
    const reqEvRaw = await this.getSetting('housekeeping_require_evidence', 'true');
    const requireEvidence = String(reqEvRaw).toLowerCase() !== 'false';
    if (requireEvidence && !task.evidence_exempt) {
      const hasBefore = (task.evidence || []).some((e) => e.evidence_stage === 'BEFORE');
      const hasAfter = (task.evidence || []).some((e) => e.evidence_stage === 'AFTER');
      const hasApprovedExemption = (task.exemptions || []).some((ex) => ex.status === 'APPROVED');
      if (!hasApprovedExemption && (!hasBefore || !hasAfter)) {
        throw new ValidationError('Before and After evidence photos (or an approved evidence exemption) are required before submitting for inspection.');
      }
    }

    await pool.withTransaction(async (conn) => {
      // Create or link inspection record in existing inspections table
      const inspCode = `INSP-HK-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`;
      const todayStr = new Date().toISOString().slice(0, 10);
      const inspRes = await conn.query(
        `INSERT INTO inspections (
          inspection_code, reservation_id, guest_id, property_id, apartment_id,
          inspector_id, inspection_type, condition_rating, notes, status, scheduled_date,
          housekeeping_task_id, inspection_outcome, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, 'CHECKOUT', 'GOOD', ?, 'IN_PROGRESS', ?, ?, 'PENDING', ?) RETURNING id`,
        [
          inspCode,
          task.reservation_id || null,
          task.guest_id || null,
          task.property_id,
          task.apartment_id,
          user.id,
          notes || `Submitted by attendant for inspection (${task.task_code})`,
          todayStr,
          taskId,
          user.id,
        ]
      );
      const inspectionId = extractInsertId(inspRes);

      await conn.query(
        `UPDATE housekeeping_tasks
         SET status = 'AWAITING_INSPECTION',
             submitted_for_inspection_at = NOW(),
             attendant_notes = COALESCE(?, attendant_notes),
             latest_inspection_id = ?,
             updated_at = NOW()
         WHERE id = ?`,
        [notes || null, inspectionId, taskId]
      );

      // Update apartment housekeeping_status = 'CLEANED' (NOT INSPECTED_READY!)
      await conn.query(
        `UPDATE apartments
         SET housekeeping_status = 'CLEANED',
             status = CASE WHEN status IN ('OCCUPIED', 'MAINTENANCE', 'BLOCKED', 'OUT_OF_SERVICE') THEN status ELSE 'CLEANING' END,
             updated_by = ?,
             updated_at = NOW()
         WHERE id = ?`,
        [user.id, task.apartment_id]
      );

      await this.recordEvent(conn, {
        taskId,
        actorUserId: user.id,
        actorRole: user.role,
        eventType: 'SUBMITTED_FOR_INSPECTION',
        summary: `Cleaning completed by attendant and submitted for supervisor inspection (Inspection ${inspCode}).`,
        metadata: { inspectionId, inspectionCode: inspCode },
      });
    });

    await this.notifyPropertyTeam({
      propertyId: task.property_id,
      title: `Inspection Required: Unit ${task.unit_number}`,
      message: `${task.task_code} submitted for inspection by ${user.name || 'attendant'}.`,
      eventType: 'SUBMITTED_FOR_INSPECTION',
      metadata: { taskId, taskCode: task.task_code, apartmentId: task.apartment_id },
    });

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'HOUSEKEEPING_SUBMITTED_FOR_INSPECTION',
      entityType: 'housekeeping_task',
      entityId: String(taskId),
    }).catch(() => {});

    return this.getTaskDetail(taskId, user);
  }

  /**
   * Supervisor inspection (Pass / Fail / Re-clean + separation of duties + maintenance gate)
   */
  static async inspectTask(taskId, { outcome, itemResults = [], notes = '', overrideSeparationReason = null, conditionRating = 'GOOD' }, user, req = null) {
    this.requireSupervisor(user, 'approve or fail housekeeping inspections');
    const task = await this.getTaskDetail(taskId, user);

    if (task.status !== 'AWAITING_INSPECTION') {
      throw new ConflictError(`Task must be AWAITING_INSPECTION to inspect (current: ${task.status}).`);
    }

    const normOutcome = String(outcome || '').toUpperCase();
    if (!['PASSED', 'FAILED'].includes(normOutcome)) {
      throw new ValidationError('Inspection outcome must be PASSED or FAILED.');
    }

    // Separation of duties: cleaner cannot approve their own inspection without explicit authorized override
    let separationOverridden = false;
    if (task.assigned_user_id && Number(task.assigned_user_id) === Number(user.id)) {
      if (!overrideSeparationReason || String(overrideSeparationReason).trim().length < 5) {
        throw new ForbiddenError('Separation of duties: You cannot inspect your own cleaning task without an explicit authorized override reason.');
      }
      separationOverridden = true;
    }

    let maintenanceBlockActive = false;
    let blockReason = null;

    await pool.withTransaction(async (conn) => {
      // Update checklist inspection outcomes
      for (const ir of itemResults) {
        if (ir.id && ['PASSED', 'FAILED'].includes(String(ir.inspectionStatus || '').toUpperCase())) {
          await conn.query(
            `UPDATE housekeeping_task_checklist_items
             SET inspection_status = ?, inspector_notes = ?, inspected_by_id = ?, inspected_at = NOW()
             WHERE id = ? AND task_id = ?`,
            [String(ir.inspectionStatus).toUpperCase(), ir.inspectorNotes || null, user.id, ir.id, taskId]
          );
        }
      }

      if (normOutcome === 'PASSED') {
        // Mark remaining pending items PASSED
        await conn.query(
          `UPDATE housekeeping_task_checklist_items
           SET inspection_status = 'PASSED', inspected_by_id = COALESCE(inspected_by_id, ?), inspected_at = COALESCE(inspected_at, NOW())
           WHERE task_id = ? AND inspection_status = 'PENDING'`,
          [user.id, taskId]
        );

        // Check unresolved maintenance on this apartment or linked maintenance ticket
        const aptRes = await conn.query('SELECT status, maintenance_status FROM apartments WHERE id = ? FOR UPDATE', [task.apartment_id]);
        const apt = extractRows(aptRes)[0];
        const openMaintRes = await conn.query(
          `SELECT id, issue_code, status FROM maintenance_requests
           WHERE apartment_id = ? AND status IN ('OPEN', 'IN_PROGRESS') AND (blocking_unit = 1 OR priority = 'CRITICAL')
           LIMIT 1`,
          [task.apartment_id]
        );
        const openMaint = extractRows(openMaintRes);
        if ((apt && apt.maintenance_status !== 'OPERATIONAL') || openMaint.length > 0) {
          maintenanceBlockActive = true;
          blockReason = openMaint.length > 0
            ? `Unresolved blocking maintenance work order #${openMaint[0].issue_code}`
            : `Apartment maintenance_status is ${apt.maintenance_status}`;
        }

        if (task.latest_inspection_id) {
          await conn.query(
            `UPDATE inspections
             SET status = ?, inspection_outcome = 'PASSED', condition_rating = ?, inspector_id = ?,
                 inspected_by_role = ?, override_separation_reason = ?, notes = COALESCE(?, notes), completed_at = NOW(), updated_by = ?
             WHERE id = ?`,
            [
              maintenanceBlockActive ? 'FOLLOW_UP' : 'COMPLETED',
              conditionRating,
              user.id,
              user.role,
              separationOverridden ? String(overrideSeparationReason).trim() : null,
              notes || null,
              user.id,
              task.latest_inspection_id,
            ]
          );
        }

        if (maintenanceBlockActive) {
          await conn.query(
            `UPDATE housekeeping_tasks SET status = 'MAINTENANCE_BLOCKED', updated_at = NOW() WHERE id = ?`,
            [taskId]
          );
          await this.recordEvent(conn, {
            taskId,
            actorUserId: user.id,
            actorRole: user.role,
            eventType: 'INSPECTION_PASSED_WITH_MAINTENANCE_HOLD',
            summary: `Cleaning inspection PASSED, but unit remains MAINTENANCE_BLOCKED (${blockReason}).`,
            metadata: { blockReason, separationOverridden },
          });
        } else {
          await conn.query(
            `UPDATE housekeeping_tasks SET status = 'COMPLETED', completed_at = NOW(), updated_at = NOW() WHERE id = ?`,
            [taskId]
          );
          await conn.query(
            `UPDATE apartments
             SET housekeeping_status = 'INSPECTED_READY',
                 status = CASE WHEN status IN ('OCCUPIED', 'MAINTENANCE', 'BLOCKED', 'OUT_OF_SERVICE') THEN status ELSE 'READY' END,
                 updated_by = ?,
                 updated_at = NOW()
             WHERE id = ?`,
            [user.id, task.apartment_id]
          );
          await this.recordEvent(conn, {
            taskId,
            actorUserId: user.id,
            actorRole: user.role,
            eventType: 'INSPECTION_PASSED_UNIT_READY',
            summary: `Inspection PASSED by ${user.name || 'Supervisor'}. Unit ${task.unit_number} released as READY.`,
            metadata: { separationOverridden, overrideSeparationReason },
          });
        }
      } else {
        // FAILED -> Return to RECLEAN_REQUIRED
        if (task.latest_inspection_id) {
          await conn.query(
            `UPDATE inspections
             SET status = 'FOLLOW_UP', inspection_outcome = 'FAILED', condition_rating = ?, inspector_id = ?,
                 inspected_by_role = ?, notes = COALESCE(?, notes), completed_at = NOW(), updated_by = ?
             WHERE id = ?`,
            ['POOR', user.id, user.role, notes || 'Inspection failed; re-clean required.', user.id, task.latest_inspection_id]
          );
        }
        await conn.query(
          `UPDATE housekeeping_tasks
           SET status = 'RECLEAN_REQUIRED',
               reclean_count = reclean_count + 1,
               updated_at = NOW()
           WHERE id = ?`,
          [taskId]
        );
        await conn.query(
          `UPDATE apartments
           SET housekeeping_status = 'DIRTY',
               status = CASE WHEN status IN ('OCCUPIED', 'MAINTENANCE', 'BLOCKED', 'OUT_OF_SERVICE') THEN status ELSE 'DIRTY' END,
               updated_by = ?,
               updated_at = NOW()
           WHERE id = ?`,
          [user.id, task.apartment_id]
        );
        await this.recordEvent(conn, {
          taskId,
          actorUserId: user.id,
          actorRole: user.role,
          eventType: 'INSPECTION_FAILED_RECLEAN_REQUIRED',
          summary: `Inspection FAILED by ${user.name || 'Supervisor'}. Returned for re-cleaning. ${notes || ''}`.trim(),
          metadata: { notes },
        });
      }
    });

    if (normOutcome === 'FAILED') {
      await this.notifyPropertyTeam({
        propertyId: task.property_id,
        title: `Inspection Failed — Re-Clean Required: Unit ${task.unit_number}`,
        message: `${task.task_code} failed inspection. Comments: ${notes || 'See failed checklist items.'}`,
        eventType: 'INSPECTION_FAILED',
        metadata: { taskId, taskCode: task.task_code },
        targetUserIds: task.assigned_user_id ? [task.assigned_user_id] : null,
      });
    } else if (!maintenanceBlockActive) {
      await this.notifyPropertyTeam({
        propertyId: task.property_id,
        title: `Unit Ready for Check-In: Unit ${task.unit_number}`,
        message: `${task.task_code} passed inspection and Unit ${task.unit_number} is now READY.`,
        eventType: 'UNIT_RELEASED_READY',
        metadata: { taskId, taskCode: task.task_code, apartmentId: task.apartment_id },
      });
    }

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: normOutcome === 'PASSED' ? 'HOUSEKEEPING_INSPECTION_PASSED' : 'HOUSEKEEPING_INSPECTION_FAILED',
      entityType: 'housekeeping_task',
      entityId: String(taskId),
      newValues: { outcome: normOutcome, maintenanceBlockActive, separationOverridden, notes },
    }).catch(() => {});

    return this.getTaskDetail(taskId, user);
  }

  /**
   * Report a maintenance defect directly from housekeeping -> creates authoritative Stage 2.5A work order
   */
  static async reportDefect(taskId, { issueTitle, description, category = 'GENERAL', priority = 'HIGH', blockingUnit = false }, user, req = null) {
    const task = await this.getTaskDetail(taskId, user);
    const role = String(user.role || '').toUpperCase();
    if (!SUPERVISOR_ROLES.includes(role) && Number(task.assigned_user_id) !== Number(user.id)) {
      throw new ForbiddenError('Access denied: Only the assigned attendant or supervisor can report defects on this task.');
    }
    if (!issueTitle || String(issueTitle).trim().length < 3) {
      throw new ValidationError('Defect issue title is required.');
    }

    const workOrder = await MaintenanceService.createMaintenance(
      {
        property_id: task.property_id,
        apartment_id: task.apartment_id,
        reservation_id: task.reservation_id || null,
        issue_title: String(issueTitle).trim(),
        description: `${description || ''}\n\n[Reported from Housekeeping Task ${task.task_code}]`.trim(),
        category,
        priority,
        blocking_unit: Boolean(blockingUnit) || String(priority).toUpperCase() === 'CRITICAL',
      },
      user,
      req
    );

    const isBlocking = Boolean(blockingUnit) || String(priority).toUpperCase() === 'CRITICAL';

    await pool.withTransaction(async (conn) => {
      await conn.query(
        `UPDATE housekeeping_tasks
         SET linked_maintenance_id = ?,
             status = CASE WHEN ? AND status NOT IN ('COMPLETED', 'CANCELLED') THEN 'MAINTENANCE_BLOCKED' ELSE status END,
             updated_at = NOW()
         WHERE id = ?`,
        [workOrder.id, isBlocking, taskId]
      );

      await this.recordEvent(conn, {
        taskId,
        actorUserId: user.id,
        actorRole: user.role,
        eventType: 'MAINTENANCE_DEFECT_REPORTED',
        summary: `Maintenance work order ${workOrder.issue_code} created (${priority}${isBlocking ? ', BLOCKING UNIT' : ''}): ${workOrder.issue_title}`,
        metadata: { maintenanceId: workOrder.id, issueCode: workOrder.issue_code, isBlocking },
      });
    });

    await this.notifyPropertyTeam({
      propertyId: task.property_id,
      title: `Maintenance Defect Reported in Turnover: Unit ${task.unit_number}`,
      message: `${workOrder.issue_code} (${workOrder.issue_title}) linked to ${task.task_code}.`,
      eventType: 'MAINTENANCE_DEFECT_REPORTED',
      metadata: { taskId, maintenanceId: workOrder.id, issueCode: workOrder.issue_code },
    });

    return this.getTaskDetail(taskId, user);
  }

  /**
   * Configurable Checklist Templates
   */
  static async listChecklistTemplates({ propertyId, category } = {}, user) {
    const params = [];
    const where = ['is_active = TRUE'];
    if (propertyId && propertyId !== 'all') {
      this.validatePropertyScope(user, propertyId);
      where.push('(property_id = ? OR property_id IS NULL)');
      params.push(parseInt(propertyId, 10));
    }
    if (category && category !== 'ALL') {
      where.push('category IN (?, \'ALL\')');
      params.push(String(category).toUpperCase());
    }
    const res = await pool.query(
      `SELECT * FROM housekeeping_checklist_templates WHERE ${where.join(' AND ')} ORDER BY property_id NULLS FIRST, sort_order ASC, id ASC`,
      params
    );
    return extractRows(res);
  }

  static async createChecklistTemplate(data, user) {
    this.requireSupervisor(user, 'configure housekeeping checklist templates');
    const propertyId = data.property_id ? parseInt(data.property_id, 10) : null;
    if (propertyId) this.validatePropertyScope(user, propertyId);
    if (!data.area_key || !data.area_label || !data.item_label) {
      throw new ValidationError('area_key, area_label, and item_label are required.');
    }
    const res = await pool.query(
      `INSERT INTO housekeeping_checklist_templates
       (property_id, category, area_key, area_label, item_label, is_required, sort_order, is_active, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, TRUE, ?) RETURNING *`,
      [
        propertyId,
        String(data.category || 'ALL').toUpperCase(),
        String(data.area_key).toUpperCase(),
        String(data.area_label).trim(),
        String(data.item_label).trim(),
        data.is_required !== false,
        parseInt(data.sort_order, 10) || 10,
        user.id,
      ]
    );
    return extractRows(res)[0];
  }

  static async deleteChecklistTemplate(templateId, user) {
    this.requireSupervisor(user, 'delete housekeeping checklist templates');
    await pool.query('UPDATE housekeeping_checklist_templates SET is_active = FALSE, updated_by = ?, updated_at = NOW() WHERE id = ?', [user.id, templateId]);
    return { deleted: true, id: templateId };
  }

  /**
   * Overdue escalation
   */
  static async escalateOverdueTasks(user) {
    this.requireSupervisor(user, 'escalate overdue housekeeping tasks');
    const role = String(user.role || '').toUpperCase();
    const params = [];
    let propFilter = '';
    if (!['SUPER_ADMIN', 'ADMIN'].includes(role) && user.propertyId) {
      propFilter = 'AND t.property_id = ?';
      params.push(parseInt(user.propertyId, 10));
    }

    const res = await pool.query(
      `SELECT t.*, a.unit_number FROM housekeeping_tasks t
       JOIN apartments a ON a.id = t.apartment_id
       WHERE t.expected_completion_at < NOW()
         AND t.status NOT IN ('COMPLETED', 'CANCELLED')
         AND t.overdue_escalated_at IS NULL
         ${propFilter}`,
      params
    );
    const overdue = extractRows(res);
    for (const t of overdue) {
      await pool.query('UPDATE housekeeping_tasks SET overdue_escalated_at = NOW(), updated_at = NOW() WHERE id = ?', [t.id]);
      await this.recordEvent(pool, {
        taskId: t.id,
        actorUserId: user.id,
        actorRole: user.role,
        eventType: 'OVERDUE_ESCALATED',
        summary: `Overdue turnover task ${t.task_code} escalated to management.`,
      });
      await this.notifyPropertyTeam({
        propertyId: t.property_id,
        title: `Overdue Turnover Escalated: Unit ${t.unit_number}`,
        message: `${t.task_code} exceeded expected completion deadline.`,
        eventType: 'TASK_OVERDUE',
        metadata: { taskId: t.id, taskCode: t.task_code },
      });
    }
    return { escalatedCount: overdue.length, taskIds: overdue.map((t) => t.id) };
  }

  /**
   * Front-Office & Management Unit Readiness Summary
   */
  static async getFrontOfficeReadinessSummary({ propertyId } = {}, user) {
    const role = String(user?.role || '').toUpperCase();
    const params = [];
    let propClause = '';
    if (!['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(role)) {
      if (!user?.propertyId) throw new ForbiddenError('Access denied: User is not assigned to any property.');
      propClause = 'AND a.property_id = ?';
      params.push(parseInt(user.propertyId, 10));
    } else if (propertyId && propertyId !== 'all') {
      propClause = 'AND a.property_id = ?';
      params.push(parseInt(propertyId, 10));
    }

    const unitsRes = await pool.query(
      `SELECT a.id, a.property_id, p.name AS property_name, a.unit_number, a.unit_name,
              a.status AS unit_status, a.housekeeping_status, a.maintenance_status,
              ht.id AS active_task_id, ht.task_code AS active_task_code, ht.status AS active_task_status,
              ht.expected_completion_at, u.name AS assigned_attendant_name
       FROM apartments a
       JOIN properties p ON p.id = a.property_id
       LEFT JOIN LATERAL (
         SELECT * FROM housekeeping_tasks
         WHERE apartment_id = a.id AND status NOT IN ('COMPLETED', 'CANCELLED')
         ORDER BY created_at DESC LIMIT 1
       ) ht ON TRUE
       LEFT JOIN users u ON u.id = ht.assigned_user_id
       WHERE a.is_active = TRUE ${propClause}
       ORDER BY a.property_id ASC, a.unit_number ASC`,
      params
    );
    const units = extractRows(unitsRes).map((u) => {
      let readinessReason = 'Ready for guest check-in';
      if (u.maintenance_status !== 'OPERATIONAL' || u.unit_status === 'MAINTENANCE') {
        readinessReason = `Blocked by maintenance (${u.maintenance_status})`;
      } else if (u.active_task_status === 'INSPECTION_FAILED' || u.active_task_status === 'RECLEAN_REQUIRED') {
        readinessReason = 'Failed inspection — re-clean required';
      } else if (u.housekeeping_status === 'CLEANED' || u.active_task_status === 'AWAITING_INSPECTION') {
        readinessReason = 'Cleaned — awaiting supervisor inspection';
      } else if (u.housekeeping_status === 'CLEANING_IN_PROGRESS' || u.unit_status === 'CLEANING') {
        readinessReason = `Cleaning in progress${u.assigned_attendant_name ? ` (${u.assigned_attendant_name})` : ''}`;
      } else if (u.housekeeping_status === 'DIRTY' || u.unit_status === 'DIRTY') {
        readinessReason = 'Awaiting cleaning assignment/start';
      } else if (u.unit_status === 'OCCUPIED') {
        readinessReason = 'Currently occupied';
      }
      return { ...u, readinessReason };
    });

    const todayStr = new Date().toISOString().slice(0, 10);
    const arrParams = [...params, todayStr];
    const arrivalsRes = await pool.query(
      `SELECT r.id AS reservation_id, r.reservation_code, r.tenant_name, r.check_in_date,
              a.id AS apartment_id, a.unit_number, a.status AS unit_status, a.housekeeping_status, a.maintenance_status
       FROM reservations r
       JOIN apartments a ON a.id = r.apartment_id
       WHERE r.status = 'CONFIRMED'
         ${propClause}
         AND r.check_in_date <= ?
         AND (a.housekeeping_status != 'INSPECTED_READY' OR a.maintenance_status != 'OPERATIONAL' OR a.status NOT IN ('AVAILABLE', 'READY'))
       ORDER BY r.check_in_date ASC`,
      arrParams
    );

    return {
      counts: {
        awaitingCleaning: units.filter((u) => u.housekeeping_status === 'DIRTY' || u.unit_status === 'DIRTY').length,
        cleaningInProgress: units.filter((u) => u.housekeeping_status === 'CLEANING_IN_PROGRESS').length,
        awaitingInspection: units.filter((u) => u.housekeeping_status === 'CLEANED' || u.active_task_status === 'AWAITING_INSPECTION').length,
        failedInspection: units.filter((u) => ['INSPECTION_FAILED', 'RECLEAN_REQUIRED'].includes(u.active_task_status)).length,
        maintenanceBlocked: units.filter((u) => u.maintenance_status !== 'OPERATIONAL' || u.unit_status === 'MAINTENANCE').length,
        readyForCheckIn: units.filter((u) => u.housekeeping_status === 'INSPECTED_READY' && u.maintenance_status === 'OPERATIONAL' && ['AVAILABLE', 'READY'].includes(u.unit_status)).length,
      },
      units,
      affectedArrivals: extractRows(arrivalsRes),
    };
  }

  /**
   * Timestamp-based Operational Metrics & Reporting
   */
  static async getReportingMetrics({ propertyId, startDate, endDate } = {}, user) {
    const role = String(user?.role || '').toUpperCase();
    const params = [];
    const where = ['1=1'];
    if (!['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(role)) {
      if (!user?.propertyId) throw new ForbiddenError('Access denied: User is not assigned to any property.');
      where.push('t.property_id = ?');
      params.push(parseInt(user.propertyId, 10));
    } else if (propertyId && propertyId !== 'all') {
      where.push('t.property_id = ?');
      params.push(parseInt(propertyId, 10));
    }
    if (startDate) {
      where.push('t.created_at >= ?');
      params.push(new Date(`${startDate}T00:00:00Z`));
    }
    if (endDate) {
      where.push('t.created_at <= ?');
      params.push(new Date(`${endDate}T23:59:59Z`));
    }

    const summaryRes = await pool.query(
      `SELECT
         COUNT(*)::int AS total_tasks,
         SUM(CASE WHEN t.status = 'UNASSIGNED' THEN 1 ELSE 0 END)::int AS unassigned_tasks,
         SUM(CASE WHEN t.status = 'IN_PROGRESS' THEN 1 ELSE 0 END)::int AS in_progress_tasks,
         SUM(CASE WHEN t.status = 'AWAITING_INSPECTION' THEN 1 ELSE 0 END)::int AS awaiting_inspection_tasks,
         SUM(CASE WHEN t.status IN ('INSPECTION_FAILED', 'RECLEAN_REQUIRED') THEN 1 ELSE 0 END)::int AS failed_or_reclean_tasks,
         SUM(COALESCE(t.reclean_count, 0))::int AS total_recleans,
         SUM(CASE WHEN t.expected_completion_at < NOW() AND t.status NOT IN ('COMPLETED', 'CANCELLED') THEN 1 ELSE 0 END)::int AS overdue_tasks,
         SUM(CASE WHEN t.status = 'MAINTENANCE_BLOCKED' OR t.linked_maintenance_id IS NOT NULL THEN 1 ELSE 0 END)::int AS maintenance_related_count,
         ROUND(AVG(EXTRACT(EPOCH FROM (t.started_at - t.checkout_at)) / 60.0) FILTER (WHERE t.started_at IS NOT NULL AND t.checkout_at IS NOT NULL), 1) AS avg_checkout_to_start_mins,
         ROUND(AVG(EXTRACT(EPOCH FROM (t.submitted_for_inspection_at - t.started_at)) / 60.0) FILTER (WHERE t.submitted_for_inspection_at IS NOT NULL AND t.started_at IS NOT NULL), 1) AS avg_cleaning_duration_mins,
         ROUND(AVG(EXTRACT(EPOCH FROM (t.completed_at - t.checkout_at)) / 60.0) FILTER (WHERE t.completed_at IS NOT NULL AND t.checkout_at IS NOT NULL), 1) AS avg_checkout_to_ready_mins
       FROM housekeeping_tasks t
       WHERE ${where.join(' AND ')}`,
      params
    );

    const byAttendantRes = await pool.query(
      `SELECT u.id AS user_id, u.name,
              COUNT(t.id)::int AS assigned_count,
              SUM(CASE WHEN t.status = 'COMPLETED' THEN 1 ELSE 0 END)::int AS completed_count,
              SUM(COALESCE(t.reclean_count, 0))::int AS reclean_count
       FROM housekeeping_tasks t
       JOIN users u ON u.id = t.assigned_user_id
       WHERE ${where.join(' AND ')}
       GROUP BY u.id, u.name
       ORDER BY completed_count DESC`,
      params
    );

    return {
      summary: extractRows(summaryRes)[0] || {},
      attendantPerformance: extractRows(byAttendantRes),
    };
  }
}

module.exports = HousekeepingService;
