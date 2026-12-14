const pool = require('../../db/pool');
const auditService = require('../../core/audit/audit.service');
const {
  ValidationError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
} = require('../../core/errors/apiError');
const {
  OPERATIONS_CATALOGUE,
  getOperationByKey,
  isRoleEligibleForOperation,
} = require('./operationsCatalogue');
const EmployeeOnboardingService = require('../employees/employeeOnboarding.service');

const ELIGIBLE_STAFF_ROLES = ['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];

function unwrapRows(raw) {
  return Array.isArray(raw?.[0]) ? raw[0] : raw;
}

function formatRoleDisplay(role) {
  const upper = String(role || '').toUpperCase();
  if (upper === 'ADMIN') return 'ADMIN';
  if (upper === 'OPERATIONS_MANAGER' || upper === 'MANAGER') return 'MANAGER';
  return upper;
}

class OwnerOperationsService {
  static assertOwnerOnly(caller) {
    if (!caller || String(caller.role || '').toUpperCase() !== 'OWNER') {
      throw new ForbiddenError('Only the Property Owner may access Staff & Operations Management.');
    }
  }

  /**
   * List all Admin and Manager accounts with their current operational assignments
   */
  static async listEligibleStaff({ search = '', role = 'ALL', status = 'ALL' } = {}, caller) {
    this.assertOwnerOnly(caller);

    let sql = `
      SELECT u.id, u.name, u.email, u.phone, u.role, u.property_id, u.status, u.last_login_at, u.created_at,
             p.name AS property_name, p.code AS property_code
      FROM users u
      LEFT JOIN properties p ON u.property_id = p.id
      WHERE UPPER(u.role) IN ('ADMIN', 'MANAGER', 'OPERATIONS_MANAGER')
    `;
    const params = [];

    const cleanRole = String(role || 'ALL').toUpperCase();
    if (cleanRole === 'ADMIN') {
      sql += " AND UPPER(u.role) = 'ADMIN'";
    } else if (cleanRole === 'MANAGER' || cleanRole === 'OPERATIONS_MANAGER') {
      sql += " AND UPPER(u.role) IN ('MANAGER', 'OPERATIONS_MANAGER')";
    }

    const cleanStatus = String(status || 'ALL').toUpperCase();
    if (cleanStatus === 'ACTIVE' || cleanStatus === 'INACTIVE') {
      sql += ' AND u.status = ?';
      params.push(cleanStatus);
    }

    if (search && String(search).trim()) {
      const q = `%${String(search).trim().toLowerCase()}%`;
      sql += ' AND (LOWER(u.name) LIKE ? OR LOWER(u.email) LIKE ?)';
      params.push(q, q);
    }

    sql += ' ORDER BY u.id ASC';

    const users = await pool.query(sql, params);
    const assignments = await pool.query(
      `SELECT operation_key, operation_name, category, assigned_user_id, assigned_at, updated_at
       FROM operational_assignments
       WHERE assignment_status = 'ASSIGNED' AND assigned_user_id IS NOT NULL`
    );
    const employeeRows = await pool.query(
      `SELECT e.id AS employee_id, e.user_id, e.employee_code, e.employment_status,
              e.profile_completed, ep.employee_id AS profile_employee_id
       FROM employees e
       LEFT JOIN employee_profiles ep ON ep.employee_id = e.id`
    );
    const employeeByUser = new Map((employeeRows || []).map((row) => [Number(row.user_id), row]));

    const byUser = new Map();
    for (const a of assignments || []) {
      const uid = Number(a.assigned_user_id);
      if (!byUser.has(uid)) byUser.set(uid, []);
      byUser.get(uid).push({
        operationKey: a.operation_key,
        operationName: a.operation_name,
        category: a.category,
        assignedAt: a.assigned_at,
      });
    }

    return (users || []).map((u) => {
      const ops = byUser.get(Number(u.id)) || [];
      const employee = employeeByUser.get(Number(u.id)) || null;
      return {
        id: u.id,
        name: u.name,
        email: u.email,
        phone: u.phone || null,
        role: u.role,
        roleLabel: formatRoleDisplay(u.role),
        propertyId: u.property_id,
        propertyName: u.property_name || null,
        propertyCode: u.property_code || null,
        status: u.status,
        lastLoginAt: u.last_login_at,
        createdAt: u.created_at,
        employeeId: employee?.employee_id || null,
        employeeCode: employee?.employee_code || null,
        employmentStatus: employee?.employment_status || null,
        profileCompleted: Boolean(employee?.profile_completed && employee?.profile_employee_id),
        onboardingStatus: employee
          ? (employee.profile_completed && employee.profile_employee_id ? 'COMPLETE' : 'PROFILE_INCOMPLETE')
          : 'EMPLOYEE_RECORD_MISSING',
        assignedOperationsCount: ops.length,
        assignedOperations: ops,
      };
    });
  }

  /**
   * Workforce totals are employee-authoritative. User rows are used only for
   * account metrics and are deliberately not the driving table here.
   */
  static async getEmployeeMetrics(caller) {
    this.assertOwnerOnly(caller);

    const employees = await pool.query(
      `SELECT e.id, e.user_id, e.employment_status, e.profile_completed,
              ep.employee_id AS profile_employee_id
       FROM employees e
       LEFT JOIN employee_profiles ep ON ep.employee_id = e.id`
    );
    const rows = employees || [];
    const totalEmployeeRecords = rows.length;
    const linkedEmployeeAccounts = rows.filter((row) => row.user_id !== null && row.user_id !== undefined).length;
    const activeEmployees = rows.filter((row) => String(row.employment_status || '').toUpperCase() === 'ACTIVE').length;
    const inactiveEmployees = totalEmployeeRecords - activeEmployees;
    const awaitingOnboarding = rows.filter((row) => !row.profile_completed).length;

    return {
      totalEmployeeRecords,
      linkedEmployeeAccounts,
      activeEmployees,
      inactiveEmployees,
      awaitingOnboarding,
    };
  }

  /**
   * Owner creates a new Admin or Manager account (strictly ADMIN or MANAGER only)
   */
  static async createStaffAccount(payload, caller, req = null) {
    this.assertOwnerOnly(caller);

    const {
      name,
      email,
      phone = null,
      password,
      role,
      status = 'ACTIVE',
      propertyId = null,
      initialOperationKeys = [],
    } = payload || {};

    if (!name || !String(name).trim()) {
      throw new ValidationError('Full name is required.');
    }
    if (!email || !String(email).trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) {
      throw new ValidationError('A valid email address is required.');
    }
    if (!password || String(password).length < 8) {
      throw new ValidationError('Password must be at least 8 characters long.');
    }

    const rawRole = String(role || '').trim().toUpperCase();
    if (!['ADMIN', 'MANAGER'].includes(rawRole)) {
      throw new ValidationError('Only ADMIN or MANAGER roles can be created in Staff & Operations Management.');
    }
    // Map MANAGER to BFA canonical OPERATIONS_MANAGER role
    const dbRole = rawRole === 'MANAGER' ? 'OPERATIONS_MANAGER' : 'ADMIN';

    const cleanStatus = String(status || 'ACTIVE').trim().toUpperCase();
    if (!['ACTIVE', 'INACTIVE'].includes(cleanStatus)) {
      throw new ValidationError('Status must be ACTIVE or INACTIVE.');
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const existing = await pool.query('SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1', [cleanEmail]);
    if (existing && existing.length > 0) {
      throw new ConflictError(`An account with email '${cleanEmail}' already exists.`);
    }

    const cleanKeys = Array.isArray(initialOperationKeys)
      ? Array.from(new Set(initialOperationKeys.map((k) => String(k).trim()).filter(Boolean)))
      : [];

    for (const key of cleanKeys) {
      const op = getOperationByKey(key);
      if (!op) throw new ValidationError(`Unknown operation key: ${key}`);
      if (!op.isDelegable) {
        throw new ForbiddenError(`Operation '${op.name}' is Owner-only and cannot be delegated.`);
      }
      if (!isRoleEligibleForOperation(dbRole, op)) {
        throw new ValidationError(`Role ${rawRole} is not authorized to handle '${op.name}'.`);
      }
    }

    const cleanPhone = phone ? String(phone).trim().slice(0, 40) : null;
    const cleanPropId = propertyId ? Number(propertyId) : null;
    const provisioned = await EmployeeOnboardingService.createEmployeeAccount(
      {
        name: String(name).trim(),
        fullName: String(name).trim(),
        email: cleanEmail,
        phone: cleanPhone,
        password: String(password),
        role: dbRole,
        propertyId: cleanPropId,
        status: cleanStatus,
        department: dbRole === 'ADMIN' ? 'MANAGEMENT' : 'OPERATIONS',
        jobTitle: dbRole === 'ADMIN' ? 'Operations Administrator' : 'Operations Manager',
      },
      { actor: caller, req }
    );
    const newUserId = provisioned.userId;

    await this.insertAssignmentAudit({
      operationKey: 'STAFF_ACCOUNT',
      operationName: 'Staff Account Governance',
      previousUserId: null,
      previousUserName: null,
      newUserId,
      newUserName: String(name).trim(),
      action: 'STAFF_CREATED',
      assignmentMethod: 'ACCOUNT_LIFECYCLE',
      performedByUser: caller,
      reason: `Created ${rawRole} account (${cleanStatus})`,
    });

    await auditService.log({
      actorId: caller.id,
      actorEmail: caller.email,
      actorRole: caller.role,
      action: 'OWNER_STAFF_CREATED',
      entityType: 'user',
      entityId: String(newUserId),
      newValues: { id: newUserId, employeeId: provisioned.employeeId, name: String(name).trim(), email: cleanEmail, role: dbRole, status: cleanStatus },
      requestId: req?.id,
      ipAddress: req?.ip,
      userAgent: req?.get ? req.get('user-agent') : null,
    });

    if (cleanKeys.length > 0 && cleanStatus === 'ACTIVE') {
      await this.assignOperations(
        {
          userId: newUserId,
          operationKeys: cleanKeys,
          method: 'SELECTIVE',
          reason: 'Initial assignment on account creation',
        },
        caller,
        req
      );
    }

    const staffList = await this.listEligibleStaff({}, caller);
    return staffList.find((s) => Number(s.id) === Number(newUserId));
  }

  /**
   * Owner updates permitted staff fields or activates/deactivates Admin/Manager account
   */
  static async updateStaffAccount(userId, payload, caller, req = null) {
    this.assertOwnerOnly(caller);

    const rows = await pool.query(
      'SELECT id, name, email, phone, role, property_id, status FROM users WHERE id = ? LIMIT 1',
      [Number(userId)]
    );
    if (!rows || rows.length === 0) {
      throw new NotFoundError(`Staff account #${userId} not found.`);
    }
    const existing = rows[0];
    const upperRole = String(existing.role || '').toUpperCase();
    if (!ELIGIBLE_STAFF_ROLES.includes(upperRole)) {
      throw new ForbiddenError('Only Admin and Manager accounts can be managed in Staff & Operations Management.');
    }

    if (payload?.role && formatRoleDisplay(payload.role) !== formatRoleDisplay(existing.role)) {
      throw new ForbiddenError('Role changes are not permitted through Staff & Operations Management.');
    }

    const nextName = payload?.name !== undefined ? String(payload.name).trim() : existing.name;
    if (!nextName) throw new ValidationError('Full name cannot be empty.');

    const nextPhone = payload?.phone !== undefined ? (payload.phone ? String(payload.phone).trim().slice(0, 40) : null) : existing.phone;
    const nextPropId = payload?.propertyId !== undefined ? (payload.propertyId ? Number(payload.propertyId) : null) : existing.property_id;
    const nextStatus = payload?.status ? String(payload.status).trim().toUpperCase() : existing.status;
    if (!['ACTIVE', 'INACTIVE'].includes(nextStatus)) {
      throw new ValidationError('Account status must be ACTIVE or INACTIVE.');
    }

    await pool.query(
      `UPDATE users
       SET name = ?, phone = ?, property_id = ?, status = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [nextName, nextPhone, nextPropId, nextStatus, existing.id]
    );

    const action =
      nextStatus !== existing.status
        ? nextStatus === 'ACTIVE'
          ? 'STAFF_ACTIVATED'
          : 'STAFF_DEACTIVATED'
        : 'STAFF_UPDATED';

    await this.insertAssignmentAudit({
      operationKey: 'STAFF_ACCOUNT',
      operationName: 'Staff Account Governance',
      previousUserId: existing.id,
      previousUserName: existing.name,
      newUserId: existing.id,
      newUserName: nextName,
      action,
      assignmentMethod: 'ACCOUNT_LIFECYCLE',
      performedByUser: caller,
      reason: payload?.reason || `Account updated (${nextStatus})`,
    });

    await auditService.log({
      actorId: caller.id,
      actorEmail: caller.email,
      actorRole: caller.role,
      action: `OWNER_${action}`,
      entityType: 'user',
      entityId: String(existing.id),
      oldValues: { name: existing.name, phone: existing.phone, status: existing.status },
      newValues: { name: nextName, phone: nextPhone, status: nextStatus },
      requestId: req?.id,
      ipAddress: req?.ip,
      userAgent: req?.get ? req.get('user-agent') : null,
    });

    const staffList = await this.listEligibleStaff({}, caller);
    return staffList.find((s) => Number(s.id) === Number(existing.id));
  }

  /**
   * Retrieve the real BFA Operations Catalogue merged with current primary assignments
   */
  static async getOperationsCatalogueWithAssignments(caller) {
    this.assertOwnerOnly(caller);

    const rows = await pool.query(
      `SELECT oa.*, u.name AS assignee_name, u.email AS assignee_email, u.role AS assignee_role, u.status AS assignee_status
       FROM operational_assignments oa
       LEFT JOIN users u ON oa.assigned_user_id = u.id`
    );
    const byKey = new Map();
    for (const r of rows || []) {
      byKey.set(r.operation_key, r);
    }

    return OPERATIONS_CATALOGUE.map((op) => {
      const rec = byKey.get(op.key);
      const isAssigned = Boolean(rec && rec.assignment_status === 'ASSIGNED' && rec.assigned_user_id);
      return {
        ...op,
        assignmentStatus: op.isDelegable ? (isAssigned ? 'ASSIGNED' : 'UNASSIGNED') : 'OWNER_ONLY',
        primaryAssignee: isAssigned
          ? {
              id: rec.assigned_user_id,
              name: rec.assignee_name,
              email: rec.assignee_email,
              role: rec.assignee_role,
              roleLabel: formatRoleDisplay(rec.assignee_role),
              status: rec.assignee_status,
            }
          : null,
        assignedAt: isAssigned ? rec.assigned_at : null,
        lastUpdatedAt: rec?.updated_at || null,
      };
    });
  }

  /**
   * Responsibility Dashboard summary + operational distribution breakdown
   */
  static async getDashboardSummary(caller) {
    this.assertOwnerOnly(caller);

    const staff = await this.listEligibleStaff({}, caller);
    const operations = await this.getOperationsCatalogueWithAssignments(caller);

    const delegableOps = operations.filter((o) => o.isDelegable);
    const assignedOps = delegableOps.filter((o) => o.assignmentStatus === 'ASSIGNED');
    const unassignedOps = delegableOps.filter((o) => o.assignmentStatus === 'UNASSIGNED');

    const totalAdmins = staff.filter((s) => s.roleLabel === 'ADMIN').length;
    const totalManagers = staff.filter((s) => s.roleLabel === 'MANAGER').length;
    const activeStaff = staff.filter((s) => s.status === 'ACTIVE').length;
    const inactiveStaff = staff.filter((s) => s.status !== 'ACTIVE').length;
    const employeeMetrics = await this.getEmployeeMetrics(caller);

    const sortedByCount = [...staff].sort((a, b) => b.assignedOperationsCount - a.assignedOperationsCount);
    const topAssignee = sortedByCount[0] && sortedByCount[0].assignedOperationsCount > 0 ? sortedByCount[0] : null;

    return {
      metrics: {
        totalAdmins,
        totalManagers,
        activeStaff,
        inactiveStaff,
        totalInternalEmployeeAccounts: staff.length,
        ...employeeMetrics,
        totalDelegableOperations: delegableOps.length,
        assignedOperationsCount: assignedOps.length,
        unassignedOperationsCount: unassignedOps.length,
        topAssignee: topAssignee
          ? {
              id: topAssignee.id,
              name: topAssignee.name,
              roleLabel: topAssignee.roleLabel,
              assignedOperationsCount: topAssignee.assignedOperationsCount,
            }
          : null,
      },
      staffDistribution: staff,
      operations,
      unassignedOperations: unassignedOps,
    };
  }

  /**
   * Preview ASSIGN ALL before Owner confirms (explicitly reveals transfers)
   */
  static async previewAssignAll(userId, caller) {
    this.assertOwnerOnly(caller);

    const target = await this.getEligibleStaffUserOrThrow(userId);
    const catalogue = await this.getOperationsCatalogueWithAssignments(caller);

    const willAssign = [];
    const willTransfer = [];
    const alreadyAssignedToTarget = [];
    const ineligible = [];

    for (const op of catalogue) {
      if (!op.isDelegable || !isRoleEligibleForOperation(target.role, op)) {
        ineligible.push({
          key: op.key,
          name: op.name,
          category: op.category,
          reason: !op.isDelegable
            ? 'Owner-only governance operation cannot be delegated.'
            : `Role ${formatRoleDisplay(target.role)} is not authorized for this operation.`,
        });
        continue;
      }

      if (op.primaryAssignee && Number(op.primaryAssignee.id) === Number(target.id)) {
        alreadyAssignedToTarget.push({ key: op.key, name: op.name, category: op.category });
      } else if (op.primaryAssignee) {
        willTransfer.push({
          key: op.key,
          name: op.name,
          category: op.category,
          previousAssignee: op.primaryAssignee,
        });
      } else {
        willAssign.push({ key: op.key, name: op.name, category: op.category });
      }
    }

    return {
      targetUser: {
        id: target.id,
        name: target.name,
        email: target.email,
        role: target.role,
        roleLabel: formatRoleDisplay(target.role),
        status: target.status,
      },
      willAssign,
      willTransfer,
      alreadyAssignedToTarget,
      ineligible,
    };
  }

  /**
   * Atomic ASSIGN ALL for a selected Admin or Manager
   */
  static async assignAllEligible({ userId, reason = null }, caller, req = null) {
    this.assertOwnerOnly(caller);

    const target = await this.getEligibleStaffUserOrThrow(userId);
    if (target.status !== 'ACTIVE') {
      throw new ValidationError('Cannot assign operations to an inactive staff account.');
    }

    const eligibleKeys = OPERATIONS_CATALOGUE.filter(
      (op) => op.isDelegable && isRoleEligibleForOperation(target.role, op)
    ).map((op) => op.key);

    return this.assignOperations(
      {
        userId: target.id,
        operationKeys: eligibleKeys,
        method: 'ASSIGN_ALL',
        reason: reason || `ASSIGN ALL eligible operations to ${target.name} (${formatRoleDisplay(target.role)})`,
      },
      caller,
      req
    );
  }

  /**
   * Assign or transfer one or more selected operations atomically in a transaction
   */
  static async assignOperations({ userId, operationKeys, method = 'SELECTIVE', reason = null }, caller, req = null) {
    this.assertOwnerOnly(caller);

    const target = await this.getEligibleStaffUserOrThrow(userId);
    if (target.status !== 'ACTIVE') {
      throw new ValidationError('Cannot assign operations to an inactive staff account.');
    }

    const keys = Array.isArray(operationKeys)
      ? Array.from(new Set(operationKeys.map((k) => String(k).trim()).filter(Boolean)))
      : [];
    if (keys.length === 0) {
      throw new ValidationError('At least one operation must be selected.');
    }

    for (const key of keys) {
      const op = getOperationByKey(key);
      if (!op) throw new ValidationError(`Unknown operation key: ${key}`);
      if (!op.isDelegable) {
        throw new ForbiddenError(`Operation '${op.name}' is Owner-only and cannot be delegated.`);
      }
      if (!isRoleEligibleForOperation(target.role, op)) {
        throw new ForbiddenError(
          `Role ${formatRoleDisplay(target.role)} is not authorized to handle '${op.name}'.`
        );
      }
    }

    const cleanMethod = ['INDIVIDUAL', 'SELECTIVE', 'ASSIGN_ALL'].includes(String(method).toUpperCase())
      ? String(method).toUpperCase()
      : 'SELECTIVE';

    const changes = await pool.withTransaction(async (conn) => {
      const recorded = [];

      for (const key of keys) {
        const op = getOperationByKey(key);
        const existingRaw = await conn.query(
          `SELECT id, assigned_user_id, assignment_status
           FROM operational_assignments
           WHERE operation_key = ?
           FOR UPDATE`,
          [key]
        );
        const existingRows = unwrapRows(existingRaw);
        const prev = existingRows?.[0] || null;
        const prevUserId = prev?.assignment_status === 'ASSIGNED' ? prev.assigned_user_id : null;
        let prevUserName = null;
        if (prevUserId) {
          const prevUserRaw = await conn.query('SELECT name FROM users WHERE id = ? LIMIT 1', [prevUserId]);
          prevUserName = unwrapRows(prevUserRaw)?.[0]?.name || null;
        }

        if (prevUserId && Number(prevUserId) === Number(target.id)) {
          continue; // Already assigned to target
        }

        if (pool.isPostgres()) {
          await conn.query(
            `INSERT INTO operational_assignments (
               operation_key, operation_name, category, property_id,
               assigned_user_id, assigned_role, assignment_status,
               assigned_by_user_id, assigned_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, 'ASSIGNED', ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
             ON CONFLICT (operation_key) DO UPDATE SET
               operation_name = EXCLUDED.operation_name,
               category = EXCLUDED.category,
               property_id = EXCLUDED.property_id,
               assigned_user_id = EXCLUDED.assigned_user_id,
               assigned_role = EXCLUDED.assigned_role,
               assignment_status = 'ASSIGNED',
               assigned_by_user_id = EXCLUDED.assigned_by_user_id,
               assigned_at = CURRENT_TIMESTAMP,
               updated_at = CURRENT_TIMESTAMP`,
            [op.key, op.name, op.category, target.property_id || null, target.id, target.role, caller.id]
          );
        } else {
          await conn.query(
            `INSERT INTO operational_assignments (
               operation_key, operation_name, category, property_id,
               assigned_user_id, assigned_role, assignment_status,
               assigned_by_user_id, assigned_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, 'ASSIGNED', ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
             ON DUPLICATE KEY UPDATE
               operation_name = VALUES(operation_name),
               category = VALUES(category),
               property_id = VALUES(property_id),
               assigned_user_id = VALUES(assigned_user_id),
               assigned_role = VALUES(assigned_role),
               assignment_status = 'ASSIGNED',
               assigned_by_user_id = VALUES(assigned_by_user_id),
               assigned_at = CURRENT_TIMESTAMP,
               updated_at = CURRENT_TIMESTAMP`,
            [op.key, op.name, op.category, target.property_id || null, target.id, target.role, caller.id]
          );
        }

        const action = prevUserId ? 'TRANSFERRED' : 'ASSIGNED';
        await conn.query(
          `INSERT INTO operational_assignment_audit_logs (
             operation_key, operation_name, previous_user_id, previous_user_name,
             new_user_id, new_user_name, action, assignment_method,
             performed_by_user_id, performed_by_name, reason
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            op.key,
            op.name,
            prevUserId || null,
            prevUserName || null,
            target.id,
            target.name,
            action,
            cleanMethod,
            caller.id,
            caller.name,
            reason || null,
          ]
        );

        recorded.push({ operationKey: op.key, operationName: op.name, action, previousUserName: prevUserName });
      }

      return recorded;
    });

    await auditService.log({
      actorId: caller.id,
      actorEmail: caller.email,
      actorRole: caller.role,
      action: `OWNER_OPERATIONS_${cleanMethod}`,
      entityType: 'operational_assignment',
      entityId: String(target.id),
      newValues: { targetUserId: target.id, targetName: target.name, changedCount: changes.length, keys },
      requestId: req?.id,
      ipAddress: req?.ip,
      userAgent: req?.get ? req.get('user-agent') : null,
    });

    return {
      targetUser: { id: target.id, name: target.name, roleLabel: formatRoleDisplay(target.role) },
      changedCount: changes.length,
      changes,
    };
  }

  /**
   * Unassign an operation and return it to UNASSIGNED state
   */
  static async unassignOperation({ operationKey, reason = null }, caller, req = null) {
    this.assertOwnerOnly(caller);

    const op = getOperationByKey(operationKey);
    if (!op) throw new ValidationError(`Unknown operation key: ${operationKey}`);
    if (!op.isDelegable) {
      throw new ForbiddenError('Owner-only operations cannot be modified here.');
    }

    const result = await pool.withTransaction(async (conn) => {
      const existingRaw = await conn.query(
        `SELECT id, assigned_user_id, assignment_status
         FROM operational_assignments
         WHERE operation_key = ?
         FOR UPDATE`,
        [op.key]
      );
      const existingRows = unwrapRows(existingRaw);
      const prev = existingRows?.[0] || null;
      if (!prev || prev.assignment_status !== 'ASSIGNED' || !prev.assigned_user_id) {
        return { changed: false };
      }
      const prevUserRaw = await conn.query('SELECT name FROM users WHERE id = ? LIMIT 1', [prev.assigned_user_id]);
      const prevUserName = unwrapRows(prevUserRaw)?.[0]?.name || null;

      await conn.query(
        `UPDATE operational_assignments
         SET assigned_user_id = NULL, assigned_role = NULL, assignment_status = 'UNASSIGNED',
             assigned_by_user_id = ?, updated_at = CURRENT_TIMESTAMP
         WHERE operation_key = ?`,
        [caller.id, op.key]
      );

      await conn.query(
        `INSERT INTO operational_assignment_audit_logs (
           operation_key, operation_name, previous_user_id, previous_user_name,
           new_user_id, new_user_name, action, assignment_method,
           performed_by_user_id, performed_by_name, reason
         ) VALUES (?, ?, ?, ?, NULL, NULL, 'UNASSIGNED', 'UNASSIGN', ?, ?, ?)`,
        [op.key, op.name, prev.assigned_user_id, prevUserName, caller.id, caller.name, reason || null]
      );

      return { changed: true, previousUserId: prev.assigned_user_id, previousUserName: prevUserName };
    });

    await auditService.log({
      actorId: caller.id,
      actorEmail: caller.email,
      actorRole: caller.role,
      action: 'OWNER_OPERATION_UNASSIGNED',
      entityType: 'operational_assignment',
      entityId: op.key,
      newValues: result,
      requestId: req?.id,
      ipAddress: req?.ip,
      userAgent: req?.get ? req.get('user-agent') : null,
    });

    return { operationKey: op.key, ...result };
  }

  /**
   * Append-only Assignment Audit History
   */
  static async getAssignmentHistory({ operationKey = '', userId = '', limit = 100 } = {}, caller) {
    this.assertOwnerOnly(caller);

    let sql = 'SELECT * FROM operational_assignment_audit_logs WHERE 1=1';
    const params = [];

    if (operationKey && String(operationKey).trim()) {
      sql += ' AND operation_key = ?';
      params.push(String(operationKey).trim());
    }
    if (userId && !isNaN(Number(userId))) {
      sql += ' AND (previous_user_id = ? OR new_user_id = ?)';
      params.push(Number(userId), Number(userId));
    }

    const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 500);
    sql += ` ORDER BY created_at DESC, id DESC LIMIT ${safeLimit}`;

    return pool.query(sql, params);
  }

  static async getEligibleStaffUserOrThrow(userId) {
    const rows = await pool.query(
      'SELECT id, name, email, role, property_id, status FROM users WHERE id = ? LIMIT 1',
      [Number(userId)]
    );
    if (!rows || rows.length === 0) {
      throw new NotFoundError(`Staff account #${userId} not found.`);
    }
    const user = rows[0];
    if (!ELIGIBLE_STAFF_ROLES.includes(String(user.role || '').toUpperCase())) {
      throw new ForbiddenError('Operational responsibilities can only be assigned to Admin or Manager accounts.');
    }
    return user;
  }

  static async insertAssignmentAudit({
    operationKey,
    operationName,
    previousUserId,
    previousUserName,
    newUserId,
    newUserName,
    action,
    assignmentMethod,
    performedByUser,
    reason,
  }) {
    await pool.query(
      `INSERT INTO operational_assignment_audit_logs (
         operation_key, operation_name, previous_user_id, previous_user_name,
         new_user_id, new_user_name, action, assignment_method,
         performed_by_user_id, performed_by_name, reason
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        operationKey,
        operationName,
        previousUserId || null,
        previousUserName || null,
        newUserId || null,
        newUserName || null,
        action,
        assignmentMethod,
        performedByUser.id,
        performedByUser.name || 'Owner',
        reason || null,
      ]
    );
  }
}

module.exports = OwnerOperationsService;
