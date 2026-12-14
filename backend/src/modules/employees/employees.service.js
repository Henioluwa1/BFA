const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const EmployeesRepository = require('./employees.repository');
const EmployeeActivitiesService = require('./employeeActivities.service');
const EmployeePerformanceService = require('./employeePerformance.service');
const EmployeeEvaluationsService = require('./employeeEvaluations.service');
const EmployeeIdCardsService = require('./employeeIdCards.service');
const AccessControlService = require('../../core/access/accessControl.service');
const AuditService = require('../../core/audit/audit.service');
const { ValidationError, ConflictError, NotFoundError, ForbiddenError, BadRequestError } = require('../../core/errors/apiError');
const { validateImageUpload } = require('../../utils/fileSignatureValidator');
const pool = require('../../db/pool');

const ALLOWED_PHOTO_MIMES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_PHOTO_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

class EmployeesService {
  /**
   * List employees with filtering and property scoping
   */
  static async listEmployees(query, req = null) {
    const user = req?.user;
    return EmployeesRepository.findAll({
      ...query,
      user,
    });
  }

  /**
   * Get employee by ID with property scoping
   */
  static async getEmployeeById(id, req = null) {
    const employee = await EmployeesRepository.findById(id);
    if (!employee) {
      throw new NotFoundError(`Employee #${id} not found.`);
    }

    const user = req?.user;
    if (
      user &&
      user.propertyId &&
      !['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes((user.role || '').toUpperCase()) &&
      employee.property_id &&
      parseInt(employee.property_id, 10) !== parseInt(user.propertyId, 10)
    ) {
      throw new ForbiddenError('Access denied: You do not have authorization for this property.');
    }

    employee.profile = {
      date_of_birth: employee.date_of_birth,
      gender: employee.gender,
      address: employee.address,
      address_line1: employee.address,
      city: employee.city,
      state: employee.state,
      postal_code: employee.postal_code,
      emergency_contact_name: employee.emergency_contact_name,
      emergency_contact_phone: employee.emergency_contact_phone,
      emergency_contact_relation: employee.emergency_contact_relation,
      emergency_contact_relationship: employee.emergency_contact_relation,
      qualifications: employee.qualifications,
      skills: employee.skills,
      bio_notes: employee.bio_notes,
    };

    return employee;
  }

  /**
   * Get employee directory statistics
   */
  static async getStats(query, req = null) {
    const user = req?.user;
    return EmployeesRepository.getStats({
      ...query,
      user,
    });
  }

  /**
   * Register new employee
   */
  static async createEmployee(data, req = null) {
    const user = req?.user;

    // Capability check: EMPLOYEE_CREATE
    const capCheck = await AccessControlService.canAccess(user, 'EMPLOYEE_CREATE');
    if (!capCheck.allowed) {
      throw new ForbiddenError(`Employee creation requires authorized capability (${capCheck.reason}).`);
    }

    if (!data.first_name || !data.first_name.trim()) {
      throw new ValidationError('First name is required.');
    }
    if (!data.last_name || !data.last_name.trim()) {
      throw new ValidationError('Last name is required.');
    }
    if (!data.email || !data.email.trim()) {
      throw new ValidationError('Email address is required.');
    }
    if (!data.phone || !data.phone.trim()) {
      throw new ValidationError('Phone number is required.');
    }
    if (!data.job_title || !data.job_title.trim()) {
      throw new ValidationError('Job title / position is required.');
    }

    const cleanEmail = data.email.trim().toLowerCase();
    const existingEmail = await EmployeesRepository.findByEmail(cleanEmail);
    if (existingEmail) {
      throw new ConflictError(`An employee with email '${cleanEmail}' already exists (ID: #${existingEmail.id}).`);
    }

    // Property scoping for creator
    let propertyId = data.property_id ? parseInt(data.property_id, 10) : null;
    if (user && user.propertyId && !['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes((user.role || '').toUpperCase())) {
      propertyId = parseInt(user.propertyId, 10);
    }

    // Auto-generate employee code if not provided
    const rawCode = data.employee_code || data.staff_code;
    let employeeCode = rawCode ? rawCode.trim().toUpperCase() : null;
    if (!employeeCode) {
      const randomSuffix = Math.floor(Math.random() * 900 + 100);
      employeeCode = `BFA-EMP-${Date.now().toString().slice(-4)}${randomSuffix}`;
    }

    const existingCode = await EmployeesRepository.findByCode(employeeCode);
    if (existingCode) {
      throw new ConflictError(`Employee code '${employeeCode}' is already in use.`);
    }

    let insertId;
    await pool.withTransaction(async (conn) => {
      insertId = await EmployeesRepository.create(
        {
          employee_code: employeeCode,
          user_id: data.user_id ? parseInt(data.user_id, 10) : null,
          property_id: propertyId,
          manager_id: data.manager_id ? parseInt(data.manager_id, 10) : null,
          first_name: data.first_name,
          last_name: data.last_name,
          email: cleanEmail,
          phone: data.phone,
          department: data.department || 'OPERATIONS',
          job_title: data.job_title,
          employment_type: data.employment_type || 'FULL_TIME',
          employment_status: data.employment_status || 'ACTIVE',
          hire_date: data.hire_date || new Date().toISOString().slice(0, 10),
          photo_url: data.photo_url || null,
        },
        conn
      );

      // Create profile record if profile fields supplied
      await EmployeesRepository.upsertProfile(
        insertId,
        {
          date_of_birth: data.date_of_birth,
          gender: data.gender,
          address: data.address,
          city: data.city,
          state: data.state,
          postal_code: data.postal_code,
          emergency_contact_name: data.emergency_contact_name,
          emergency_contact_phone: data.emergency_contact_phone,
          emergency_contact_relation: data.emergency_contact_relation,
          qualifications: data.qualifications,
          skills: data.skills,
          bio_notes: data.bio_notes,
        },
        conn
      );

      // Record activity
      await EmployeeActivitiesService.recordActivity(
        {
          employeeId: insertId,
          propertyId,
          activityType: 'EMPLOYEE_CREATED',
          activityCategory: 'PROFILE',
          description: `Employee record created: ${data.first_name} ${data.last_name} (${employeeCode})`,
          relatedEntityType: 'employee',
          relatedEntityId: insertId,
        },
        conn
      );
    });

    const created = await EmployeesRepository.findById(insertId);

    await AuditService.record({
      req,
      actorId: user?.id,
      actorEmail: user?.email,
      actorRole: user?.role,
      action: 'EMPLOYEE_CREATED',
      entityType: 'employee',
      entityId: String(insertId),
      newValues: {
        employeeCode,
        fullName: created.full_name,
        email: cleanEmail,
        department: created.department,
        jobTitle: created.job_title,
      },
    });

    return created;
  }

  /**
   * Update employee record
   */
  static async updateEmployee(id, data, req = null) {
    const existing = await this.getEmployeeById(id, req);
    const user = req?.user;

    // Capability check: EMPLOYEE_UPDATE
    const capCheck = await AccessControlService.canAccess(user, 'EMPLOYEE_UPDATE');
    if (!capCheck.allowed) {
      throw new ForbiddenError(`Employee update requires authorized capability (${capCheck.reason}).`);
    }

    if (data.email) {
      const cleanEmail = data.email.trim().toLowerCase();
      const existingEmail = await EmployeesRepository.findByEmail(cleanEmail);
      if (existingEmail && parseInt(existingEmail.id, 10) !== parseInt(id, 10)) {
        throw new ConflictError(`Email '${cleanEmail}' is already registered to another employee (#${existingEmail.id}).`);
      }
    }

    // Normalize profile aliases
    const normalizedData = { ...data };
    if (normalizedData.address_line1 && !normalizedData.address) {
      normalizedData.address = normalizedData.address_line1;
    }
    if (normalizedData.emergency_contact_relationship && !normalizedData.emergency_contact_relation) {
      normalizedData.emergency_contact_relation = normalizedData.emergency_contact_relationship;
    }

    await pool.withTransaction(async (conn) => {
      await EmployeesRepository.update(id, normalizedData, conn);

      // Upsert profile fields if provided
      if (
        normalizedData.date_of_birth !== undefined ||
        normalizedData.gender !== undefined ||
        normalizedData.address !== undefined ||
        normalizedData.city !== undefined ||
        normalizedData.state !== undefined ||
        normalizedData.postal_code !== undefined ||
        normalizedData.emergency_contact_name !== undefined ||
        normalizedData.emergency_contact_phone !== undefined ||
        normalizedData.emergency_contact_relation !== undefined ||
        normalizedData.qualifications !== undefined ||
        normalizedData.skills !== undefined ||
        normalizedData.bio_notes !== undefined
      ) {
        await EmployeesRepository.upsertProfile(id, normalizedData, conn);
      }

      await EmployeeActivitiesService.recordActivity(
        {
          employeeId: id,
          propertyId: existing.property_id,
          activityType: 'PROFILE_UPDATED',
          activityCategory: 'PROFILE',
          description: `Employee profile updated by management (${user?.name || 'Admin'})`,
          relatedEntityType: 'employee',
          relatedEntityId: id,
        },
        conn
      );
    });

    const updated = await this.getEmployeeById(id, req);

    await AuditService.record({
      req,
      actorId: user?.id,
      actorEmail: user?.email,
      actorRole: user?.role,
      action: 'EMPLOYEE_UPDATED',
      entityType: 'employee',
      entityId: String(id),
      oldValues: {
        fullName: existing.full_name,
        department: existing.department,
        jobTitle: existing.job_title,
        status: existing.employment_status,
      },
      newValues: {
        fullName: updated.full_name,
        department: updated.department,
        jobTitle: updated.job_title,
        status: updated.employment_status,
      },
    });

    return updated;
  }

  /**
   * Update employment status (ACTIVE, ON_LEAVE, SUSPENDED, TERMINATED)
   */
  static async updateStatus(id, statusInput, req = null) {
    const existing = await this.getEmployeeById(id, req);
    const user = req?.user;

    const rawStatus = typeof statusInput === 'object' && statusInput !== null
      ? (statusInput.status || statusInput.employment_status)
      : statusInput;
    const rawReason = typeof statusInput === 'object' && statusInput !== null
      ? (statusInput.reason || statusInput.status_reason)
      : 'Employment status adjustment';

    const validStatuses = ['ACTIVE', 'ON_LEAVE', 'SUSPENDED', 'TERMINATED'];
    const cleanStatus = String(rawStatus || '').toUpperCase();
    if (!validStatuses.includes(cleanStatus)) {
      throw new ValidationError(`Invalid employment status. Allowed values: ${validStatuses.join(', ')}`);
    }

    // Capability check: EMPLOYEE_DEACTIVATE
    const capCheck = await AccessControlService.canAccess(user, 'EMPLOYEE_DEACTIVATE');
    if (!capCheck.allowed) {
      throw new ForbiddenError(`Status update requires authorized capability (${capCheck.reason}).`);
    }

    const terminationDate = cleanStatus === 'TERMINATED' ? new Date().toISOString().slice(0, 10) : null;

    await pool.withTransaction(async (conn) => {
      await EmployeesRepository.update(
        id,
        {
          employment_status: cleanStatus,
          termination_date: terminationDate,
        },
        conn
      );

      // If terminated or suspended, revoke active ID card (Gate 11.12)
      if (['TERMINATED', 'SUSPENDED'].includes(cleanStatus)) {
        const activeCard = await EmployeeIdCardsService.getActiveCardForEmployee(id, req).catch(() => null);
        if (activeCard) {
          await EmployeeIdCardsService.revokeCard(
            activeCard.id,
            { reason: `Automatic card revocation due to employment status change (${cleanStatus})` },
            user,
            req
          );
        }
      }

      await EmployeeActivitiesService.recordActivity(
        {
          employeeId: id,
          propertyId: existing.property_id,
          activityType: 'STATUS_CHANGED',
          activityCategory: 'SECURITY',
          description: `Employment status changed from ${existing.employment_status} to ${cleanStatus}`,
          relatedEntityType: 'employee',
          relatedEntityId: id,
        },
        conn
      );
    });

    const updated = await EmployeesRepository.findById(id);

    await AuditService.record({
      req,
      actorId: user?.id,
      actorEmail: user?.email,
      actorRole: user?.role,
      action: 'EMPLOYEE_STATUS_UPDATED',
      entityType: 'employee',
      entityId: String(id),
      oldValues: { status: existing.employment_status },
      newValues: { status: cleanStatus },
    });

    return updated;
  }

  /**
   * Upload & replace employee profile photo (Gate 11.4)
   * Supports base64 data URI payload or binary payload
   */
  static async uploadPhoto(id, photoData, req = null) {
    const employee = await this.getEmployeeById(id, req);
    const user = req?.user;

    // Self or authorized management role check (STAFF/RECEPTIONIST can NEVER replace another employee's photo)
    const isSelf = employee.user_id && user && Number(employee.user_id) === Number(user.id);
    if (!isSelf) {
      const roleUpper = String(user?.role || '').toUpperCase();
      if (!['SUPER_ADMIN', 'ADMIN', 'OWNER', 'OPERATIONS_MANAGER', 'MANAGER'].includes(roleUpper)) {
        throw new ForbiddenError('You are not authorized to replace another employee\'s profile photograph.');
      }
      const capCheck = await AccessControlService.canAccess(user, 'EMPLOYEE_UPDATE');
      if (!capCheck.allowed) {
        throw new ForbiddenError(`Photo upload requires authorized capability (${capCheck.reason}).`);
      }
    }

    const rawPayload = photoData?.photo_base64 || photoData?.photoBase64;
    if (!rawPayload || typeof rawPayload !== 'string') {
      throw new BadRequestError('Invalid image payload: photo_base64 or photoBase64 is required.');
    }

    const { buffer, mimeType, ext } = validateImageUpload({
      fileData: rawPayload,
      fileType: photoData?.mimeType || 'image/jpeg',
      fileName: photoData?.fileName || '',
      maxSizeBytes: MAX_PHOTO_SIZE_BYTES,
      label: 'Employee photo',
    });

    // Ensure uploads directory exists
    const uploadsDir = path.resolve(__dirname, '../../../uploads/employees');
    if (!fs.existsSync(uploadsDir)) {
      fs.mkdirSync(uploadsDir, { recursive: true });
    }

    // Clean up any existing photos for this employee in uploadsDir
    try {
      const existingFiles = fs.readdirSync(uploadsDir);
      for (const f of existingFiles) {
        if (f.startsWith(`emp_${employee.id}_`)) {
          fs.unlinkSync(path.join(uploadsDir, f));
        }
      }
    } catch {
      // Ignore
    }

    const randomName = `emp_${employee.id}_${Date.now()}_${crypto.randomBytes(8).toString('hex')}.${ext}`;
    const filePath = path.join(uploadsDir, randomName);
    fs.writeFileSync(filePath, buffer);

    const photoUrl = `/api/v1/employees/${employee.id}/photo?v=${Date.now()}`;
    await pool.query(
      'UPDATE employees SET photo_url = ?, photo_data = ?, photo_mime = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [photoUrl, buffer, mimeType, id]
    );
    if (employee.user_id) {
      await pool.query(
        'UPDATE users SET photo_url = ?, photo_data = ?, photo_mime = ? WHERE id = ?',
        [photoUrl, buffer, mimeType, employee.user_id]
      );
    }
    await this.syncProfileCompletion(employee.user_id || null, id);
    const updated = await EmployeesRepository.findById(id);

    await EmployeeActivitiesService.recordActivity({
      employeeId: id,
      propertyId: employee.property_id,
      activityType: 'PROFILE_PHOTO_UPDATED',
      activityCategory: 'PROFILE',
      description: `Profile photograph updated by ${user?.name || 'User'}`,
      relatedEntityType: 'employee',
      relatedEntityId: id,
    });

    await AuditService.record({
      req,
      actorId: user?.id,
      actorEmail: user?.email,
      actorRole: user?.role,
      action: 'EMPLOYEE_PHOTO_UPDATED',
      entityType: 'employee',
      entityId: String(id),
      newValues: { photoFile: randomName, photoUrl },
    });

    return updated;
  }

  static computeProfileCompletion(profile, userRow = null) {
    const fullName = String(profile?.full_name || userRow?.name || '').trim();
    const phone = String(profile?.phone || '').trim();
    const address = String(profile?.address || '').trim();
    const city = String(profile?.city || '').trim();
    const state = String(profile?.state || '').trim();
    const emergencyContactName = String(profile?.emergency_contact_name || '').trim();
    const emergencyContactPhone = String(profile?.emergency_contact_phone || '').trim();
    const emergencyContactRelation = String(profile?.emergency_contact_relation || '').trim();
    const qualifications = String(profile?.qualifications || '').trim();
    const skills = String(profile?.skills || '').trim();
    const jobTitle = String(profile?.job_title || userRow?.role || '').trim();

    const missingFields = [];
    if (!fullName) missingFields.push('full_name');
    if (!phone) missingFields.push('phone');
    if (!address) missingFields.push('address');
    if (!city) missingFields.push('city');
    if (!state) missingFields.push('state');
    if (!emergencyContactName) missingFields.push('emergency_contact_name');
    if (!emergencyContactPhone) missingFields.push('emergency_contact_phone');
    if (!emergencyContactRelation) missingFields.push('emergency_contact_relation');
    if (!qualifications) missingFields.push('qualifications');
    if (!skills) missingFields.push('skills');
    if (!jobTitle) missingFields.push('job_title');

    // Keep this list aligned with the mandatory self-service completion form.
    // Profile photographs are optional here because the completion form does
    // not collect one; they remain available through the separate photo flow.
    const totalChecks = 11;
    const passedChecks = totalChecks - missingFields.length;
    const percentage = Math.max(0, Math.min(100, Math.round((passedChecks / totalChecks) * 100)));
    const isComplete = missingFields.length === 0;
    const needsOnboarding = Boolean(userRow?.needs_onboarding);
    const showWelcomePopup = needsOnboarding && !isComplete;

    return {
      isComplete,
      percentage,
      missingFields,
      needsOnboarding,
      showWelcomePopup,
    };
  }

  static async syncProfileCompletion(userId = null, employeeId = null) {
    let emp = null;
    let uRow = null;
    if (employeeId) {
      emp = await EmployeesRepository.findById(employeeId);
      if (emp?.user_id && !userId) userId = emp.user_id;
    } else if (userId) {
      emp = await EmployeesRepository.findByUserId(userId);
    }
    if (userId) {
      const uRows = await pool.query(
        'SELECT id, name, role, photo_url, needs_onboarding, profile_completed FROM users WHERE id = ? LIMIT 1',
        [userId]
      );
      uRow = uRows[0] || null;
    }

    const comp = this.computeProfileCompletion(emp || { is_user_profile: true, full_name: uRow?.name, photo_url: uRow?.photo_url, job_title: uRow?.role }, uRow);
    if (emp && emp.id) {
      await pool.query(
        'UPDATE employees SET profile_completed = ?, profile_completed_at = CASE WHEN ? THEN COALESCE(profile_completed_at, CURRENT_TIMESTAMP) ELSE NULL END WHERE id = ?',
        [comp.isComplete, comp.isComplete, emp.id]
      );
    }
    if (userId) {
      await pool.query(
        'UPDATE users SET profile_completed = ?, profile_completed_at = CASE WHEN ? THEN COALESCE(profile_completed_at, CURRENT_TIMESTAMP) ELSE NULL END, needs_onboarding = CASE WHEN ? THEN FALSE ELSE needs_onboarding END WHERE id = ?',
        [comp.isComplete, comp.isComplete, comp.isComplete, userId]
      );
    }
    return comp;
  }

  static async uploadMyPhoto(photoData, req) {
    const user = req?.user;
    if (!user || !user.id) {
      throw new ForbiddenError('Authentication required.');
    }

    const employee = await EmployeesRepository.findByUserId(user.id);
    if (employee) {
      await this.uploadPhoto(employee.id, photoData, req);
      return this.getMyProfile(req);
    }

    const rawPayload = photoData?.photo_base64 || photoData?.photoBase64;
    if (!rawPayload || typeof rawPayload !== 'string') {
      throw new BadRequestError('Invalid image payload: photo_base64 or photoBase64 is required.');
    }

    const { buffer, mimeType } = validateImageUpload({
      fileData: rawPayload,
      fileType: photoData?.mimeType || 'image/jpeg',
      fileName: photoData?.fileName || '',
      maxSizeBytes: MAX_PHOTO_SIZE_BYTES,
      label: 'Profile photo',
    });

    const photoUrl = `/api/v1/employees/user-${user.id}/photo?v=${Date.now()}`;
    await pool.query(
      'UPDATE users SET photo_url = ?, photo_data = ?, photo_mime = ? WHERE id = ?',
      [photoUrl, buffer, mimeType, user.id]
    );
    await this.syncProfileCompletion(user.id, null);
    return this.getMyProfile(req);
  }

  static async dismissWelcomePopup(req) {
    const user = req?.user;
    if (!user || !user.id) {
      throw new ForbiddenError('Authentication required.');
    }
    await pool.query('UPDATE users SET welcome_dismissed_at = CURRENT_TIMESTAMP WHERE id = ?', [user.id]);
    return { dismissed: true };
  }

  /**
   * Employee Self-Service: Get current logged-in employee profile (Gate 11.14)
   */
  static async getMyProfile(req) {
    const user = req?.user;
    if (!user || !user.id) {
      throw new ForbiddenError('Authentication required.');
    }

    const userRows = await pool.query(
      `SELECT u.id, u.name, u.email, u.role, u.property_id, u.status, u.created_at,
              u.photo_url, u.needs_onboarding, u.profile_completed, p.name as property_name
       FROM users u
       LEFT JOIN properties p ON u.property_id = p.id
       WHERE u.id = ? LIMIT 1`,
      [user.id]
    );
    const uRow = userRows[0] || null;

    const employee = await EmployeesRepository.findByUserId(user.id);
    if (employee) {
      if (!employee.photo_url && uRow?.photo_url) {
        employee.photo_url = uRow.photo_url;
      }
      employee.profileCompletion = this.computeProfileCompletion(employee, uRow);
      return employee;
    }

    // Synthesize profile for system administrators / non-staff users
    if (uRow) {
      const u = uRow;
      const nameParts = (u.name || 'System User').trim().split(' ');
      const synthesized = {
        id: `user-${u.id}`,
        user_id: u.id,
        is_user_profile: true,
        employee_code: `USR-${String(u.id).padStart(4, '0')}`,
        first_name: nameParts[0] || u.name,
        last_name: nameParts.slice(1).join(' ') || '',
        full_name: u.name,
        email: u.email,
        phone: '',
        photo_url: u.photo_url || null,
        department: ['SUPER_ADMIN', 'ADMIN', 'OWNER'].includes(u.role) ? 'EXECUTIVE' : 'OPERATIONS',
        job_title: (u.role || 'USER').replace(/_/g, ' '),
        employment_status: u.status || 'ACTIVE',
        property_id: u.property_id,
        property_name: u.property_name || 'All Properties (Global)',
        hire_date: u.created_at || new Date().toISOString(),
      };
      synthesized.profileCompletion = this.computeProfileCompletion(synthesized, uRow);
      return synthesized;
    }

    throw new NotFoundError('No employee record associated with your user account.');
  }

  /**
   * Employee Self-Service: Update allowed personal information (Gate 11.14)
   * Strictly forbids altering employee ID, department, manager, property, or status!
   */
  static async updateMyProfile(data, req) {
    let myProfile = await this.getMyProfile(req);

    // Whitelist only allowed personal fields
    const safeData = {
      phone: data.phone !== undefined ? data.phone.trim() : myProfile.phone,
      address: data.address,
      city: data.city,
      state: data.state,
      postal_code: data.postal_code,
      emergency_contact_name: data.emergency_contact_name,
      emergency_contact_phone: data.emergency_contact_phone,
      emergency_contact_relation: data.emergency_contact_relation,
      qualifications: data.qualifications,
      skills: data.skills,
      bio_notes: data.bio_notes,
    };

    await pool.withTransaction(async (conn) => {
      // Materialize a missing employee shell and its profile on the same
      // connection. A profile failure must roll back the employee insert.
      if (myProfile.is_user_profile) {
        const first = myProfile.first_name || 'BFA';
        const last = myProfile.last_name || 'User';
        const code = `${myProfile.employee_code}-${Date.now()}`;
        const employeeId = await EmployeesRepository.create(
          {
            employee_code: code,
            user_id: req.user.id,
            property_id: myProfile.property_id || null,
            first_name: first,
            last_name: last,
            email: myProfile.email,
            phone: safeData.phone || 'PENDING',
            department: myProfile.department || 'OPERATIONS',
            job_title: myProfile.job_title || 'STAFF',
            employment_type: 'FULL_TIME',
            employment_status: 'ACTIVE',
            hire_date: new Date().toISOString().slice(0, 10),
          },
          conn
        );
        if (!employeeId) throw new ConflictError('Employee identifier could not be confirmed.');
        myProfile = { ...myProfile, id: employeeId, user_id: req.user.id, is_user_profile: false };
      }

      await EmployeesRepository.update(myProfile.id, { phone: safeData.phone }, conn);
      await EmployeesRepository.upsertProfile(myProfile.id, safeData, conn);

      await EmployeeActivitiesService.recordActivity(
        {
          employeeId: myProfile.id,
          propertyId: myProfile.property_id,
          activityType: 'SELF_PROFILE_UPDATED',
          activityCategory: 'PROFILE',
          description: 'Employee updated personal profile details via self-service portal',
          relatedEntityType: 'employee',
          relatedEntityId: myProfile.id,
        },
        conn
      );
    });

    await AuditService.record({
      req,
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'EMPLOYEE_SELF_PROFILE_UPDATED',
      entityType: 'employee',
      entityId: String(myProfile.id),
    });

    await this.syncProfileCompletion(req.user.id, myProfile.id);
    return this.getMyProfile(req);
  }

  /**
   * Employee Self-Service: Get current employee performance
   */
  static async getMyPerformance(query, req) {
    const myProfile = await this.getMyProfile(req);
    return EmployeePerformanceService.getEmployeePerformance(myProfile.id, query);
  }

  /**
   * Employee Self-Service: Get current employee activities
   */
  static async getMyActivities(query, req) {
    const myProfile = await this.getMyProfile(req);
    return EmployeeActivitiesService.listActivities({ ...query, employeeId: myProfile.id }, req);
  }

  /**
   * Employee Self-Service: Get current employee evaluations
   */
  static async getMyEvaluations(query, req) {
    const myProfile = await this.getMyProfile(req);
    return EmployeeEvaluationsService.listEvaluations({ ...query, employeeId: myProfile.id, status: 'FINALIZED' }, req);
  }

  /**
   * Employee Self-Service: Get current employee active ID card
   */
  static async getMyIdCard(req) {
    const myProfile = await this.getMyProfile(req);
    return EmployeeIdCardsService.getActiveCardForEmployee(myProfile.id, req);
  }

  /**
   * Explicit administrative confirmed employee-to-user linking (Stage 2.5B Package A)
   * Binding policy: DEC-2.5B-01 (Option A)
   */
  static async linkUserToEmployee(employeeId, data, req) {
    const actorUser = req?.user;
    const actorRole = (actorUser?.role || '').toUpperCase();
    if (!['SUPER_ADMIN', 'ADMIN'].includes(actorRole)) {
      throw new ForbiddenError('Only Super Admin or Admin can link user accounts to employee records.');
    }

    const userId = parseInt(data?.userId || data?.user_id, 10);
    if (!userId || isNaN(userId)) {
      throw new ValidationError('A valid numeric userId is required.');
    }
    const confirmEmailMismatch = Boolean(data?.confirmEmailMismatch);

    await pool.withTransaction(async (conn) => {
      // 1. Lock employee record
      const [empRows] = await conn.query(
        'SELECT id, employee_code, first_name, last_name, full_name, email, user_id, property_id, employment_status FROM employees WHERE id = ? FOR UPDATE',
        [employeeId]
      );
      if (!empRows || empRows.length === 0) {
        throw new NotFoundError(`Employee #${employeeId} not found.`);
      }
      const employee = empRows[0];

      if (employee.user_id) {
        if (parseInt(employee.user_id, 10) === userId) {
          return;
        }
        throw new ConflictError(
          `Employee #${employee.employee_code} (${employee.full_name}) is already linked to user account #${employee.user_id}.`
        );
      }

      // 2. Lock user record
      const [uRows] = await conn.query(
        'SELECT id, name, email, role, status, property_id FROM users WHERE id = ? FOR UPDATE',
        [userId]
      );
      if (!uRows || uRows.length === 0) {
        throw new NotFoundError(`User account #${userId} not found.`);
      }
      const targetUser = uRows[0];

      // 3. Verify user is not already linked to another employee
      const [existingLink] = await conn.query(
        'SELECT id, employee_code, full_name FROM employees WHERE user_id = ? AND id != ? LIMIT 1',
        [userId, employeeId]
      );
      if (existingLink && existingLink.length > 0) {
        throw new ConflictError(
          `User #${userId} (${targetUser.email}) is already linked to employee #${existingLink[0].employee_code} (${existingLink[0].full_name}).`
        );
      }

      // 4. Email match candidate check (DEC-2.5B-01 Option A)
      const empEmail = (employee.email || '').trim().toLowerCase();
      const userEmail = (targetUser.email || '').trim().toLowerCase();
      if (empEmail !== userEmail && !confirmEmailMismatch) {
        throw new ValidationError(
          `Email mismatch: Employee email '${employee.email}' does not match user account email '${targetUser.email}'. ` +
          'Explicit administrative confirmation is required (pass confirmEmailMismatch: true).'
        );
      }

      // 5. Update link
      await conn.query('UPDATE employees SET user_id = ? WHERE id = ?', [userId, employeeId]);

      // 6. Record activity
      await EmployeeActivitiesService.recordActivity(
        {
          employeeId: employee.id,
          propertyId: employee.property_id,
          activityType: 'USER_ACCOUNT_LINKED',
          activityCategory: 'ADMINISTRATION',
          description: `Linked employee record to user account #${userId} (${targetUser.email})${empEmail !== userEmail ? ' with email mismatch confirmation' : ''}`,
          relatedEntityType: 'user',
          relatedEntityId: userId,
        },
        conn
      );
    });

    const updatedEmployee = await EmployeesRepository.findById(employeeId);

    // Immutable audit record
    await AuditService.record({
      req,
      actorId: actorUser?.id,
      actorEmail: actorUser?.email,
      actorRole: actorUser?.role,
      action: 'EMPLOYEE_USER_LINKED',
      entityType: 'employee',
      entityId: String(employeeId),
      newValues: {
        userId,
        confirmEmailMismatch,
      },
    });

    return updatedEmployee;
  }
}

module.exports = EmployeesService;
