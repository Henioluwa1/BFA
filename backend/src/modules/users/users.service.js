const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const pool = require('../../db/pool');
const EmployeeOnboardingService = require('../employees/employeeOnboarding.service');
const auditService = require('../../core/audit/audit.service');
const { ValidationError, ForbiddenError, NotFoundError, ConflictError } = require('../../core/errors/apiError');
const { getRolePermissions } = require('../auth/auth.service');

const PRIMARY_SUPER_ADMIN_EMAIL = 'superadmin@bfa.com';

const SYSTEM_ROLES = [
  {
    role: 'SUPER_ADMIN',
    name: 'Super Admin',
    desc: 'Technical platform administrator. System diagnostics, technical configuration, and security control.',
    color: 'danger',
  },
  {
    role: 'OWNER',
    name: 'Property Owner (Sovereign)',
    desc: 'Executive business oversight, portfolio performance, financial statements, and dual-review publication approvals.',
    color: 'success',
  },
  {
    role: 'ADMIN',
    name: 'System Admin',
    desc: 'Full operational administration. Manages staff accounts, property rates, dual-review approvals, and operational records.',
    color: 'primary',
  },
  {
    role: 'OPERATIONS_MANAGER',
    name: 'Operations Manager',
    desc: 'Property-level operational supervision. Manages assigned apartments, staff, workforce rosters, attendance, leave approvals, readiness, and property content submissions.',
    color: 'info',
  },
  {
    role: 'MANAGER',
    name: 'Property Manager',
    desc: 'Property-scoped day-to-day management, submissions, staff coordination, reservations, and assigned operational work.',
    color: 'info',
  },
  {
    role: 'RECEPTIONIST',
    name: 'Reception / Front Desk',
    desc: 'Guest arrivals, departures, check-in/out, front desk claim desk, and payment receipt recording.',
    color: 'neutral',
  },
  {
    role: 'STAFF',
    name: 'Operations & Staff',
    desc: 'Housekeeping status updates, unit inspections, maintenance ticket execution, and turnaround operations.',
    color: 'warning',
  },
  {
    role: 'AGENT',
    name: 'Third-Party Booking Agent',
    desc: 'External booking partner. Restricted strictly to self-attributable reservations and commission payouts.',
    color: 'neutral',
  },
];

class UsersService {
  static async deleteOwner(id, caller = null, req = null) {
    if (String(caller?.role || '').toUpperCase() !== 'SUPER_ADMIN') {
      throw new ForbiddenError('Only Super Admin may delete an Owner profile.');
    }
    const existing = await this.getUserById(id);
    if (existing.role !== 'OWNER') {
      throw new ValidationError('This action is restricted to Owner profiles.');
    }
    await pool.query('DELETE FROM users WHERE id = ?', [id]);
    try {
      await auditService.log({ actorId: caller.id, actorEmail: caller.email, actorRole: caller.role, action: 'USER_DELETED', entityType: 'user', entityId: String(id), oldValues: existing, newValues: null, requestId: req?.id, ipAddress: req?.ip, userAgent: req?.get ? req.get('user-agent') : null });
    } catch (auditError) {
      console.error('[UsersService] USER_DELETED audit failed:', auditError.message);
    }
    return { id: Number(id), deleted: true, email: existing.email, role: existing.role };
  }
  /**
   * List users with property filtering and permission scoping
   */
  static async listUsers(query = {}, caller = null) {
    let sql = `
      SELECT 
        u.id, 
        u.name, 
        u.email, 
        u.role, 
        u.property_id, 
        u.agent_id, 
        u.status, 
        u.last_login_at, 
        u.created_at,
        p.name AS property_name,
        p.code AS property_code
      FROM users u
      LEFT JOIN properties p ON u.property_id = p.id
      WHERE 1=1
    `;
    const params = [];

    // Property isolation: if caller is property-scoped and not super-admin/owner/admin
    if (caller && caller.propertyId && !['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes((caller.role || '').toUpperCase())) {
      sql += ' AND (u.property_id = ? OR u.property_id IS NULL)';
      params.push(caller.propertyId);
    } else if (query.propertyId && query.propertyId !== 'all') {
      sql += ' AND u.property_id = ?';
      params.push(query.propertyId);
    }

    if (query.role && query.role !== 'ALL') {
      sql += ' AND u.role = ?';
      params.push(query.role.toUpperCase());
    }

    if (query.status && query.status !== 'ALL') {
      sql += ' AND u.status = ?';
      params.push(query.status.toUpperCase());
    }

    if (query.search && query.search.trim()) {
      const q = `%${query.search.trim()}%`;
      sql += ' AND (u.name LIKE ? OR u.email LIKE ?)';
      params.push(q, q);
    }

    sql += ' ORDER BY u.id ASC';

    const users = await pool.query(sql, params);
    return users.map(u => ({
      ...u,
      permissions: getRolePermissions(u.role),
    }));
  }

  /**
   * Get single user by ID
   */
  static async getUserById(id) {
    const rows = await pool.query(
      `SELECT u.id, u.name, u.email, u.role, u.property_id, u.status, u.created_at, p.name as property_name
       FROM users u
       LEFT JOIN properties p ON u.property_id = p.id
       WHERE u.id = ? LIMIT 1`,
      [id]
    );
    if (!rows || rows.length === 0) {
      throw new NotFoundError(`User #${id} not found.`);
    }
    const user = rows[0];
    return {
      ...user,
      permissions: getRolePermissions(user.role),
    };
  }

  /**
   * Create new user with RBAC rules and single-owner constraint
   */
  static async createUser(data, caller = null, req = null) {
    const { name, email, password, role = 'STAFF', property_id = null, status = 'ACTIVE' } = data;

    if (!name || !name.trim()) {
      throw new ValidationError('Full name is required.');
    }
    const temporaryPassword = password || `BFA-${crypto.randomBytes(5).toString('base64url')}-a9`;
    if (temporaryPassword.length < 6) throw new ValidationError('Password must be at least 6 characters long.');

    const slug = String(name).trim().toLowerCase()
      .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '') || 'user';
    let cleanEmail = email?.trim()?.toLowerCase() || `${slug}@bfa.com`;
    if (!email) {
      const matches = await pool.query('SELECT email FROM users WHERE email LIKE ? ORDER BY email', [`${slug}%@bfa.com`]);
      let suffix = 1;
      while (matches.some((row) => row.email === cleanEmail)) {
        suffix += 1;
        cleanEmail = `${slug}${suffix}@bfa.com`;
      }
    }
    const rawRole = role.toUpperCase();
    const cleanRole = rawRole;

    const callerRole = String(caller?.role || '').toUpperCase();
    if (callerRole === 'SUPER_ADMIN' && cleanRole !== 'OWNER') {
      throw new ForbiddenError('Super Admin may create only the Owner account.');
    }
    if (callerRole === 'OWNER' && !['ADMIN', 'MANAGER'].includes(cleanRole)) {
      throw new ForbiddenError('Owner may create only Admin and Manager accounts.');
    }
    if (['ADMIN', 'MANAGER'].includes(callerRole) && ['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(cleanRole)) {
      throw new ForbiddenError(`${callerRole} may create subordinate operational users only.`);
    }

    // Check email uniqueness
    const existing = await pool.query('SELECT id FROM users WHERE email = ? LIMIT 1', [cleanEmail]);
    if (existing.length > 0) {
      throw new ConflictError(`User with email '${cleanEmail}' already exists.`);
    }

    // Single-Owner Governance Rule: Only ONE Owner allowed in the entire system
    if (cleanRole === 'OWNER') {
      const ownerRows = await pool.query("SELECT id, name FROM users WHERE role = 'OWNER' LIMIT 1");
      if (ownerRows.length > 0) {
        throw new ConflictError(`Single-Owner Rule Violation: Owner account already assigned to ${ownerRows[0].name} (#${ownerRows[0].id}).`);
      }
    }

    // Role elevation safety: Only SUPER_ADMIN can create another SUPER_ADMIN, ADMIN, or OWNER
    if (['SUPER_ADMIN', 'ADMIN', 'OWNER'].includes(cleanRole) && caller && callerRole !== 'SUPER_ADMIN' && callerRole !== 'OWNER') {
      throw new ForbiddenError('Only Super Admin is authorized to grant administrative or owner authority.');
    }

    if (['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER', 'RECEPTIONIST', 'STAFF'].includes(cleanRole)) {
      const provisioned = await EmployeeOnboardingService.createEmployeeAccount(
        {
          name: name.trim(),
          fullName: name.trim(),
          email: cleanEmail,
          password: temporaryPassword,
          role: cleanRole,
          propertyId: property_id,
          status,
        },
        { actor: caller, req }
      );
      const created = await this.getUserById(provisioned.userId);
      return {
        ...created,
        employeeId: provisioned.employeeId,
        temporaryPassword,
        temporaryPasswordExpiresAt: provisioned.temporaryPasswordExpiresAt || null,
      };
    }

    const passwordHash = await bcrypt.hash(temporaryPassword, 10);
    const temporaryPasswordExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const result = await pool.query(
      `INSERT INTO users (name, email, password_hash, role, property_id, status, needs_onboarding, force_password_change, temporary_password_expires_at)
       VALUES (?, ?, ?, ?, ?, ?, TRUE, TRUE, ?)`,
      [name.trim(), cleanEmail, passwordHash, cleanRole, property_id || null, status, temporaryPasswordExpiresAt]
    );

    const createdId = result.insertId ?? result.rows?.[0]?.id;
    if (!createdId) {
      throw new ConflictError('User was created but its identifier could not be confirmed. Please refresh and verify the Team list.');
    }
    const created = await this.getUserById(createdId);

    // Audit log
    try {
      await auditService.log({
        actorId: caller?.id || null,
        actorEmail: caller?.email || 'system',
        actorRole: caller?.role || 'ADMIN',
        action: 'USER_CREATED',
        entityType: 'user',
        entityId: String(created.id),
        newValues: {
          id: created.id,
          name: created.name,
          email: created.email,
          role: created.role,
          property_id: created.property_id,
          status: created.status,
        },
        requestId: req?.id,
        ipAddress: req?.ip,
        userAgent: req?.get ? req.get('user-agent') : null,
      });
    } catch (auditError) {
      // User creation must not be reported as failed after the account row
      // has committed. Audit delivery can be retried independently.
      console.error('[UsersService] USER_CREATED audit failed:', auditError.message);
    }

    return { ...created, temporaryPassword, temporaryPasswordExpiresAt: temporaryPasswordExpiresAt.toISOString() };
  }

  /**
   * Update existing user
   */
  static async updateUser(id, data, caller = null, req = null) {
    const existing = await this.getUserById(id);

    if (String(existing.email || '').toLowerCase() === PRIMARY_SUPER_ADMIN_EMAIL) {
      if (data.role && String(data.role).toUpperCase() !== 'SUPER_ADMIN') {
        throw new ForbiddenError('The primary Super Admin account cannot be downgraded.');
      }
      if (data.status && String(data.status).toUpperCase() !== 'ACTIVE') {
        throw new ForbiddenError('The primary Super Admin account cannot be deactivated.');
      }
    }

    // Non-negotiable Admin protection: Admin account cannot be deactivated or downgraded by Manager or Owner
    if (existing.role === 'ADMIN' || existing.role === 'SUPER_ADMIN' || existing.role === 'OWNER') {
      if (caller && !['SUPER_ADMIN'].includes(caller.role) && caller.id !== existing.id) {
        throw new ForbiddenError('Administrative and Owner accounts can only be managed by Super Admin.');
      }
      if (data.status && data.status !== 'ACTIVE' && existing.id === 1) {
        throw new ForbiddenError('Primary Super Admin account cannot be deactivated.');
      }
    }

    const cleanRole = data.role ? data.role.toUpperCase() : existing.role;

    // Self-elevation / self-role change protection
    if (caller && parseInt(caller.id, 10) === parseInt(id, 10) && data.role && cleanRole !== existing.role) {
      throw new ForbiddenError('Users are not permitted to change their own role.');
    }

    // Role elevation safety: Only SUPER_ADMIN can grant administrative or owner roles
    if (data.role && cleanRole !== existing.role) {
      if (['SUPER_ADMIN', 'ADMIN'].includes(cleanRole) && caller && caller.role !== 'SUPER_ADMIN') {
        throw new ForbiddenError('Only Super Admin is authorized to grant administrative authority.');
      }
      if (cleanRole === 'OWNER' && caller && caller.role !== 'SUPER_ADMIN') {
        throw new ForbiddenError('Only Super Admin is authorized to appoint an Owner account.');
      }
    }

    // Single-Owner Governance Rule check if role is changing to OWNER
    if (cleanRole === 'OWNER' && existing.role !== 'OWNER') {
      const ownerRows = await pool.query("SELECT id, name FROM users WHERE role = 'OWNER' AND id != ? LIMIT 1", [id]);
      if (ownerRows.length > 0) {
        throw new ConflictError(`Single-Owner Rule Violation: Another Owner (${ownerRows[0].name}) is already assigned.`);
      }
    }

    const updates = [];
    const params = [];

    if (data.name && data.name.trim()) {
      updates.push('name = ?');
      params.push(data.name.trim());
    }

    if (data.email && data.email.trim()) {
      const cleanEmail = data.email.trim().toLowerCase();
      if (cleanEmail !== existing.email) {
        const dup = await pool.query('SELECT id FROM users WHERE email = ? AND id != ? LIMIT 1', [cleanEmail, id]);
        if (dup.length > 0) {
          throw new ConflictError(`Email '${cleanEmail}' is already in use.`);
        }
        updates.push('email = ?');
        params.push(cleanEmail);
      }
    }

    if (data.role) {
      updates.push('role = ?');
      params.push(cleanRole);
    }

    if (data.property_id !== undefined) {
      updates.push('property_id = ?');
      params.push(data.property_id ? parseInt(data.property_id, 10) : null);
    }

    if (data.status) {
      updates.push('status = ?');
      params.push(data.status.toUpperCase());
    }

    if (data.password && data.password.length >= 6) {
      const passwordHash = await bcrypt.hash(data.password, 10);
      updates.push('password_hash = ?');
      params.push(passwordHash);
    }

    if (updates.length > 0) {
      params.push(id);
      await pool.query(`UPDATE users SET ${updates.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, params);
    }

    const updated = await this.getUserById(id);

    // Audit log
    await auditService.log({
      actorId: caller?.id || null,
      actorEmail: caller?.email || 'system',
      actorRole: caller?.role || 'ADMIN',
      action: 'USER_UPDATED',
      entityType: 'user',
      entityId: String(id),
      oldValues: { role: existing.role, status: existing.status, property_id: existing.property_id },
      newValues: { role: updated.role, status: updated.status, property_id: updated.property_id },
      requestId: req?.id,
      ipAddress: req?.ip,
      userAgent: req?.get ? req.get('user-agent') : null,
    });

    return updated;
  }

  /**
   * Return roles and their capabilities
   */
  static getRoles() {
    return SYSTEM_ROLES.map((r) => ({
      ...r,
      capabilities: getRolePermissions(r.role),
    }));
  }
}

module.exports = UsersService;
