const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const pool = require('../../db/pool');
const PropertiesRepository = require('./properties.repository');
const PropertySubmissionsService = require('./propertySubmissions.service');
const NotificationsService = require('../notifications/notifications.service');
const AuditService = require('../../core/audit/audit.service');
const { ValidationError, ConflictError, NotFoundError, ForbiddenError } = require('../../core/errors/apiError');

const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

const VALID_CATEGORIES = [
  'BUILDING_EXTERIOR',
  'BUILDING_ENTRANCE',
  'RECEPTION',
  'LOBBY',
  'SWIMMING_POOL',
  'GARDEN',
  'PARKING',
  'FACILITIES',
  'INTERIOR',
  'AMENITY',
  'OTHER',
];

const isMissingRelationError = (err) => (
  ['42P01', '42S02', 'ER_NO_SUCH_TABLE'].includes(String(err?.code || '').toUpperCase())
  || /relation .* does not exist|table .* doesn't exist|no such table/i.test(String(err?.message || ''))
);

class PropertiesService {
  static async assertPropertyNotUnderReview(propertyId) {
    const rows = await pool.query(
      `SELECT id FROM property_submissions
       WHERE property_id = ? AND entity_type = 'PROPERTY'
         AND status IN ('PENDING_OWNER_APPROVAL', 'PENDING_OPS_APPROVAL', 'SUBMITTED', 'IN_REVIEW', 'APPROVED')
       LIMIT 1`,
      [propertyId]
    );
    if (rows.length) {
      throw new ConflictError('Property content is locked while a review is active. Wait for a correction request before changing the submission.');
    }
  }

  /**
   * Validate that the user is authorized for the given property
   */
  static async validatePropertyScope(user, propertyId) {
    if (!user) return;
    const role = String(user.role || '').toUpperCase();
    if (['ADMIN', 'SUPER_ADMIN'].includes(role)) return;
    if (role === 'MANAGER' && !user.propertyId) return;
    if (!propertyId || !user.id) throw new ForbiddenError('A property assignment is required to access this record.');

    const rows = await pool.query(
      `SELECT 1
       FROM user_property_assignments
       WHERE user_id = ? AND property_id = ?
       UNION ALL
       SELECT 1 FROM users WHERE id = ? AND property_id = ?
       ${role === 'MANAGER' ? 'UNION ALL SELECT 1 FROM properties WHERE id = ? AND created_by = ?' : ''}
       LIMIT 1`,
      role === 'MANAGER'
        ? [user.id, propertyId, user.id, propertyId, propertyId, user.id]
        : [user.id, propertyId, user.id, propertyId]
    );
    if (!rows.length) {
      throw new ForbiddenError(`You are not assigned to Property #${propertyId}.`);
    }
  }

  /**
   * List all properties within user's scope
   */
  static async listProperties({ search, status, user } = {}) {
    return PropertiesRepository.findAll({ search, status, user });
  }

  static async listPropertyAssignments() {
    return pool.query(
      `SELECT upa.id, upa.user_id, u.name AS user_name, u.email, u.role,
              upa.property_id, p.name AS property_name, p.code AS property_code,
              upa.is_primary, upa.assigned_by_id, upa.assigned_at
       FROM user_property_assignments upa
       JOIN users u ON u.id = upa.user_id
       JOIN properties p ON p.id = upa.property_id
       ORDER BY p.name, u.name, upa.id`
    );
  }

  static async assignUserToProperty({ userId, propertyId, isPrimary = false }, actor, req = null) {
    const userRows = await pool.query('SELECT id, property_id FROM users WHERE id = ? LIMIT 1', [userId]);
    if (!userRows.length) throw new NotFoundError(`User #${userId} was not found.`);
    const property = await PropertiesRepository.findById(propertyId);
    if (!property) throw new NotFoundError(`Property #${propertyId} was not found.`);

    const makePrimary = Boolean(isPrimary) || !userRows[0].property_id;
    await pool.withTransaction(async (conn) => {
      if (makePrimary) {
        await conn.query('UPDATE user_property_assignments SET is_primary = FALSE WHERE user_id = ?', [userId]);
      }
      const [existing] = await conn.query(
        'SELECT id FROM user_property_assignments WHERE user_id = ? AND property_id = ? FOR UPDATE',
        [userId, propertyId]
      );
      if (existing.length) {
        await conn.query(
          'UPDATE user_property_assignments SET is_primary = ?, assigned_by_id = ?, assigned_at = CURRENT_TIMESTAMP WHERE id = ?',
          [makePrimary, actor.id, existing[0].id]
        );
      } else {
        await conn.query(
          'INSERT INTO user_property_assignments (user_id, property_id, is_primary, assigned_by_id) VALUES (?, ?, ?, ?)',
          [userId, propertyId, makePrimary, actor.id]
        );
      }
      if (makePrimary) await conn.query('UPDATE users SET property_id = ? WHERE id = ?', [propertyId, userId]);
    });

    await AuditService.record({
      req, actorId: actor.id, actorEmail: actor.email, actorRole: actor.role,
      action: 'PROPERTY_USER_ASSIGNED', entityType: 'user_property_assignment',
      entityId: `${userId}:${propertyId}`,
      newValues: { userId: Number(userId), propertyId: Number(propertyId), isPrimary: makePrimary },
    });
    return { userId: Number(userId), propertyId: Number(propertyId), isPrimary: makePrimary };
  }

  static async removeUserPropertyAssignment(userId, propertyId, actor, req = null) {
    const result = await pool.withTransaction(async (conn) => {
      const [users] = await conn.query('SELECT id, property_id FROM users WHERE id = ? FOR UPDATE', [userId]);
      if (!users.length) throw new NotFoundError(`User #${userId} was not found.`);
      const [assignments] = await conn.query(
        'SELECT id FROM user_property_assignments WHERE user_id = ? AND property_id = ? FOR UPDATE',
        [userId, propertyId]
      );
      if (!assignments.length) return { removed: false, primaryPropertyId: users[0].property_id || null };
      await conn.query('DELETE FROM user_property_assignments WHERE id = ?', [assignments[0].id]);
      let primaryPropertyId = users[0].property_id || null;
      if (String(primaryPropertyId) === String(propertyId)) {
        const [remaining] = await conn.query(
          'SELECT id, property_id FROM user_property_assignments WHERE user_id = ? ORDER BY is_primary DESC, id ASC LIMIT 1 FOR UPDATE',
          [userId]
        );
        primaryPropertyId = remaining[0]?.property_id || null;
        if (remaining[0]) await conn.query('UPDATE user_property_assignments SET is_primary = TRUE WHERE id = ?', [remaining[0].id]);
        await conn.query('UPDATE users SET property_id = ? WHERE id = ?', [primaryPropertyId, userId]);
      }
      return { removed: true, primaryPropertyId };
    });

    await AuditService.record({
      req, actorId: actor.id, actorEmail: actor.email, actorRole: actor.role,
      action: 'PROPERTY_USER_UNASSIGNED', entityType: 'user_property_assignment',
      entityId: `${userId}:${propertyId}`,
      newValues: { userId: Number(userId), propertyId: Number(propertyId), ...result },
    });
    return result;
  }

  /**
   * Get property details by ID
   */
  static async getPropertyById(id, user = null) {
    if (user) {
      await this.validatePropertyScope(user, id);
    }
    const prop = await PropertiesRepository.findById(id);
    if (!prop) {
      throw new NotFoundError(`Property with ID ${id} not found.`);
    }
    return prop;
  }

  /**
   * Create a new property
   */
  static async createProperty(data, user, req = null) {
    if (String(user?.role || '').toUpperCase() !== 'MANAGER') {
      throw new ForbiddenError('Only a Manager may initiate a new property onboarding.');
    }
    if (!data.name || !data.code || !data.address) {
      throw new ValidationError('Property name, code, and address are required.');
    }
    const propertyType = String(data.property_type || (data.category === 'EVENT_CENTRE' ? 'EVENT_VENUE' : 'ACCOMMODATION')).toUpperCase();
    if (!['ACCOMMODATION', 'EVENT_VENUE', 'MIXED_USE'].includes(propertyType)) {
      throw new ValidationError('Property type must be ACCOMMODATION, EVENT_VENUE, or MIXED_USE.');
    }

    const existing = await PropertiesRepository.findByCode(data.code.trim().toUpperCase());
    if (existing) {
      throw new ConflictError(`Property code '${data.code.toUpperCase()}' is already in use.`);
    }

    const propertyData = {
      ...data,
      property_type: propertyType,
      allow_combined_space_booking: propertyType === 'EVENT_VENUE' ? Boolean(data.allow_combined_space_booking) : false,
      city: data.city || 'Akure',
      state: data.state || 'Ondo State',
      country: data.country || 'Nigeria',
      status: 'DRAFT',
      approval_status: 'DRAFT',
      created_by: user?.id || null,
    };

    const uploadPaths = [];
    let newId;
    try {
      await pool.withTransaction(async (conn) => {
        newId = await PropertiesRepository.create(propertyData, conn);
        let propertyAmenities = [];
        if (data.building_amenities && Array.isArray(data.building_amenities)) {
          propertyAmenities = await this.savePropertyAmenities(newId, data.building_amenities, user, req, conn, uploadPaths, true);
        } else if (data.amenities && Array.isArray(data.amenities) && data.amenities.length > 0 && typeof data.amenities[0] === 'object') {
          propertyAmenities = await this.savePropertyAmenities(newId, data.amenities, user, req, conn, uploadPaths, true);
        }
      });
    } catch (err) {
      for (const filePath of uploadPaths) {
        try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch (_) {}
      }
      if (['ER_DUP_ENTRY', '23505'].includes(err.code)) {
        throw new ConflictError(`Property code '${data.code.trim().toUpperCase()}' is already in use.`);
      }
      throw err;
    }

    const created = await PropertiesRepository.findById(newId);

    await AuditService.record({
      req,
      actorId: user?.id,
      actorEmail: user?.email,
      actorRole: user?.role,
      action: 'PROPERTY_CREATED',
      entityType: 'property',
      entityId: String(newId),
      newValues: {
        id: newId,
        name: created.name,
        code: created.code,
        address: created.address,
        status: created.status,
      },
    });

    return created;
  }

  /**
   * Update property details
   */
  static async updateProperty(id, data, user, req = null) {
    if (!['MANAGER', 'OPERATIONS_MANAGER'].includes(String(user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Only an assigned Manager or Operations Manager may update property information.');
    }
    await this.validatePropertyScope(user, id);
    await this.assertPropertyNotUnderReview(id);

    const property = await this.getPropertyById(id);

    if (data.property_type !== undefined && !['ACCOMMODATION', 'EVENT_VENUE', 'MIXED_USE'].includes(String(data.property_type).toUpperCase())) {
      throw new ValidationError('Property type must be ACCOMMODATION, EVENT_VENUE, or MIXED_USE.');
    }

    if (data.code && data.code.trim().toUpperCase() !== property.code) {
      const existing = await PropertiesRepository.findByCode(data.code.trim().toUpperCase());
      if (existing && String(existing.id) !== String(id)) {
        throw new ConflictError(`Property code '${data.code.toUpperCase()}' is already in use by another property.`);
      }
    }

    const materialFields = ['name', 'address', 'location', 'district', 'city', 'state', 'description', 'environment_description', 'amenities', 'technical_specs'];
    const hasMaterialChange = materialFields.some((f) => data[f] !== undefined && JSON.stringify(data[f]) !== JSON.stringify(property[f]));
    const wasApprovedOrPublished = ['APPROVED', 'PUBLISHED'].includes(property.approval_status) || ['ACTIVE', 'PUBLISHED'].includes(property.status);

    if (wasApprovedOrPublished && hasMaterialChange && user?.id) {
      // Preserve last approved public version in approved_snapshot and trigger reapproval without replacing public display
      const snapshotToPreserve = property.approved_snapshot || {
        name: property.name,
        address: property.address,
        location: property.location,
        district: property.district,
        city: property.city,
        state: property.state,
        country: property.country,
        description: property.description,
        environment_description: property.environment_description,
        amenities: property.amenities,
        technical_specs: property.technical_specs,
      };
      await PropertiesRepository.update(id, {
        approved_snapshot: snapshotToPreserve,
        approval_status: 'PENDING_OWNER_APPROVAL',
        updated_by: user.id,
      });
      await PropertySubmissionsService.createSubmission({
        propertyId: id,
        entityType: 'PROPERTY',
        submissionType: 'CONTENT_UPDATE',
        contentSnapshot: { ...property, ...data },
        user,
        req,
      });
      return PropertiesRepository.findById(id);
    }

    await PropertiesRepository.update(id, {
      ...data,
      updated_by: user?.id || null,
    });

    const updated = await PropertiesRepository.findById(id);

    await AuditService.record({
      req,
      actorId: user?.id,
      actorEmail: user?.email,
      actorRole: user?.role,
      action: 'PROPERTY_UPDATED',
      entityType: 'property',
      entityId: String(id),
      oldValues: { name: property.name, address: property.address, status: property.status },
      newValues: { name: updated.name, address: updated.address, status: updated.status },
    });

    return updated;
  }

  /**
   * Update property status (ACTIVE, INACTIVE, MAINTENANCE, ARCHIVED)
   */
  static async updatePropertyStatus(id, status, user, req = null) {
    const role = String(user?.role || '').toUpperCase();
    const ownerExemptPublish = role === 'OWNER' && status === 'PUBLISHED';
    if (!['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'].includes(role) && !ownerExemptPublish) {
      throw new ForbiddenError('You are not authorized to change operational property status.');
    }
    await this.validatePropertyScope(user, id);

    const property = await this.getPropertyById(id);
    const validStatuses = [
      'ACTIVE', 'INACTIVE', 'MAINTENANCE', 'ARCHIVED',
      'DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED',
      'CHANGES_REQUESTED', 'PUBLISHED', 'UNPUBLISHED'
    ];
    if (!validStatuses.includes(status)) {
      throw new ValidationError(`Invalid property status. Must be one of: ${validStatuses.join(', ')}`);
    }

    if (['APPROVED', 'REJECTED', 'CHANGES_REQUESTED', 'PENDING_APPROVAL', 'DRAFT', 'UNPUBLISHED'].includes(status)
      || (status === 'PUBLISHED' && !ownerExemptPublish)) {
      throw new ForbiddenError('Approval and publication states can only be changed through the property submission workflow.');
    }

    if (ownerExemptPublish) {
      const [stageRows] = await Promise.all([
        pool.query(
          `SELECT
             EXISTS (SELECT 1 FROM users WHERE role = 'ADMIN' AND status = 'ACTIVE'
               AND COALESCE(profile_completed, FALSE) = TRUE AND COALESCE(needs_onboarding, FALSE) = FALSE) AS admin_required,
             EXISTS (SELECT 1 FROM users WHERE role IN ('OPERATIONS_MANAGER', 'MANAGER') AND status = 'ACTIVE'
               AND COALESCE(profile_completed, FALSE) = TRUE AND COALESCE(needs_onboarding, FALSE) = FALSE) AS ops_required`
        ),
      ]);
      const stages = stageRows[0] || {};
      const latest = await pool.query(
        `SELECT id, owner_review_status, admin_review_status, ops_review_status, status
         FROM property_submissions
         WHERE property_id = ?
         ORDER BY id DESC LIMIT 1`,
        [id]
      );
      const submission = latest[0];
      if (!submission || submission.owner_review_status !== 'APPROVED') {
        throw new ConflictError('Owner approval must be recorded before publishing this property.');
      }
      const adminRequired = stages.admin_required === true || stages.admin_required === 1 || stages.admin_required === '1';
      const opsRequired = stages.ops_required === true || stages.ops_required === 1 || stages.ops_required === '1';
      if (adminRequired || opsRequired) {
        throw new ConflictError(
          `Publication requires initiated reviewer approvals (Administrator: ${adminRequired ? submission.admin_review_status : 'SKIPPED'}, Operations Manager: ${opsRequired ? submission.ops_review_status : 'SKIPPED'}).`
        );
      }
      await pool.query(
        `UPDATE property_submissions
         SET admin_review_status = 'SKIPPED', ops_review_status = 'SKIPPED', status = 'APPROVED', updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [submission.id]
      );
      await PropertiesRepository.update(id, { approval_status: 'APPROVED', updated_by: user.id });
    }
    if (status === 'ACTIVE' && property.approval_status !== 'PUBLISHED') {
      throw new ForbiddenError('A property can only be made active through the explicit publication workflow.');
    }

    // If deactivating or archiving, verify active reservations
    if (['INACTIVE', 'ARCHIVED'].includes(status)) {
      const activeCount = await PropertiesRepository.getActiveReservationsCount(id);
      if (activeCount > 0) {
        throw new ConflictError(
          `Cannot deactivate Property #${id} (${property.name}). There are ${activeCount} active upcoming reservation(s) assigned to this property.`
        );
      }
    }

    const updatePayload = {
      status,
      is_archived: status === 'ARCHIVED',
      updated_by: user?.id || null,
    };
    if (['ACTIVE', 'PUBLISHED'].includes(status)) {
      updatePayload.is_archived = false;
      updatePayload.approval_status = status === 'PUBLISHED' ? 'PUBLISHED' : property.approval_status;
      updatePayload.published_at = property.published_at || new Date();
      updatePayload.published_by_id = property.published_by_id || user?.id || null;
    } else if (status === 'UNPUBLISHED') {
      updatePayload.approval_status = 'APPROVED';
    }

    await PropertiesRepository.update(id, updatePayload);

    if (['ACTIVE', 'PUBLISHED'].includes(status)) {
      await pool.query(
        "UPDATE media_assets SET is_published = 1 WHERE entity_type = 'PROPERTY' AND entity_id = ? AND is_published = 0",
        [id]
      ).catch(() => {});
    }

    const updated = await PropertiesRepository.findById(id);

    await AuditService.record({
      req,
      actorId: user?.id,
      actorEmail: user?.email,
      actorRole: user?.role,
      action: 'PROPERTY_STATUS_UPDATED',
      entityType: 'property',
      entityId: String(id),
      oldValues: { status: property.status },
      newValues: { status: updated.status },
    });

    return updated;
  }

  static async hardDeletePropertyCascade(conn, propertyId) {
    const quoteIdentifier = (value) => pool.isPostgres()
      ? `"${String(value).replace(/"/g, '""')}"`
      : `\`${String(value).replace(/`/g, '``')}\``;

    const metadataSql = pool.isPostgres()
      ? `SELECT kcu.table_name, kcu.column_name, rc.delete_rule
         FROM information_schema.key_column_usage kcu
         JOIN information_schema.referential_constraints rc
           ON rc.constraint_schema = kcu.constraint_schema
          AND rc.constraint_name = kcu.constraint_name
         JOIN information_schema.constraint_column_usage ccu
           ON ccu.constraint_schema = kcu.constraint_schema
          AND ccu.constraint_name = kcu.constraint_name
         WHERE kcu.constraint_schema = current_schema()
           AND ccu.table_name = ?`
      : `SELECT kcu.TABLE_NAME AS table_name, kcu.COLUMN_NAME AS column_name, rc.DELETE_RULE AS delete_rule
         FROM information_schema.KEY_COLUMN_USAGE kcu
         JOIN information_schema.REFERENTIAL_CONSTRAINTS rc
           ON rc.CONSTRAINT_SCHEMA = kcu.CONSTRAINT_SCHEMA
          AND rc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
         WHERE kcu.CONSTRAINT_SCHEMA = DATABASE()
           AND kcu.REFERENCED_TABLE_NAME = ?`;

    const [apartmentRows] = await conn.query(
      'SELECT id FROM apartments WHERE property_id = ? FOR UPDATE', [propertyId]
    );
    const apartmentIds = apartmentRows.map((row) => Number(row.id)).filter(Number.isFinite);
    const mediaFilePaths = new Set();

    const collectMediaFilePaths = async (entityType, ids) => {
      if (!ids.length) return;
      const placeholders = ids.map(() => '?').join(', ');
      const [mediaRows] = await conn.query(
        `SELECT file_path FROM media_assets WHERE entity_type = ? AND entity_id IN (${placeholders})`,
        [entityType, ...ids]
      );
      for (const row of mediaRows) {
        if (row.file_path) mediaFilePaths.add(row.file_path);
      }
    };

    const deleteRestrictedChildren = async (referencedTable, ids) => {
      if (!ids.length) return;
      const [references] = await conn.query(metadataSql, [referencedTable]);
      const placeholders = ids.map(() => '?').join(', ');
      for (const reference of references) {
        const rule = String(reference.delete_rule || '').toUpperCase();
        if (!['RESTRICT', 'NO ACTION'].includes(rule)) continue;
        if (String(reference.table_name).toLowerCase() === String(referencedTable).toLowerCase()) continue;
        await conn.query(
          `DELETE FROM ${quoteIdentifier(reference.table_name)} WHERE ${quoteIdentifier(reference.column_name)} IN (${placeholders})`,
          ids
        );
      }
    };

    // Remove apartment-owned rows first so apartment deletion cannot be blocked.
    await deleteRestrictedChildren('apartments', apartmentIds);

    // Media is polymorphic and therefore is not covered by the relational FK graph.
    await collectMediaFilePaths('PROPERTY', [propertyId]);
    await collectMediaFilePaths('APARTMENT', apartmentIds);
    if (apartmentIds.length) {
      const placeholders = apartmentIds.map(() => '?').join(', ');
      try {
        const [spaceMediaRows] = await conn.query(
          `SELECT file_path FROM media_assets
           WHERE internal_space_id IN (
             SELECT id FROM apartment_internal_spaces WHERE apartment_id IN (${placeholders})
           )`,
          apartmentIds
        );
        for (const row of spaceMediaRows) {
          if (row.file_path) mediaFilePaths.add(row.file_path);
        }
      } catch (err) {
        if (!isMissingRelationError(err)) throw err;
      }
    }
    await conn.query("DELETE FROM media_assets WHERE entity_type = 'PROPERTY' AND entity_id = ?", [propertyId]);
    if (apartmentIds.length) {
      const placeholders = apartmentIds.map(() => '?').join(', ');
      await conn.query(
        `DELETE FROM media_assets WHERE entity_type = 'APARTMENT' AND entity_id IN (${placeholders})`,
        apartmentIds
      );
    }

    // Explicitly remove assignment/request links; user accounts remain intact and
    // users.property_id is nulled by its existing FK rule.
    await conn.query('DELETE FROM user_property_assignments WHERE property_id = ?', [propertyId]);
    await conn.query('DELETE FROM property_deletion_requests WHERE property_id = ?', [propertyId]).catch(() => {});

    // Remove all property-owned rows whose FK would otherwise restrict deletion.
    const [propertyReferences] = await conn.query(metadataSql, ['properties']);
    for (const reference of propertyReferences) {
      const rule = String(reference.delete_rule || '').toUpperCase();
      if (!['RESTRICT', 'NO ACTION'].includes(rule)) continue;
      if (String(reference.table_name).toLowerCase() === 'properties') continue;
      await conn.query(
        `DELETE FROM ${quoteIdentifier(reference.table_name)} WHERE ${quoteIdentifier(reference.column_name)} = ?`,
        [propertyId]
      );
    }

    await conn.query('DELETE FROM properties WHERE id = ?', [propertyId]);
    return [...mediaFilePaths];
  }

  static removeDeletedPropertyMediaFiles(filePaths) {
    for (const filePath of filePaths || []) {
      try {
        if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
      } catch (err) {
        console.warn(`Could not delete property media file ${filePath}:`, err.message);
      }
    }
  }

  /**
   * Archive or delete a property.
   * Delete mode permanently removes the property and its property-owned inventory
   * in one transaction. User accounts and employee records are preserved; only
   * property assignment links are removed or nulled by their FK rules.
   */
  static async archiveOrDeleteProperty(id, user, req = null, { mode = 'archive' } = {}) {
    const ARCHIVE_ROLES = ['ADMIN', 'OWNER', 'MANAGER', 'SUPER_ADMIN'];
    if (!ARCHIVE_ROLES.includes((user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Only authorized property managers, Admins, and Owners may archive or delete properties.');
    }

    await this.validatePropertyScope(user, id);
    const property = await this.getPropertyById(id);

    if (mode !== 'delete') {
      const activeCount = await PropertiesRepository.getActiveReservationsCount(id);
      if (activeCount > 0) {
        throw new ConflictError(
          `Cannot archive Property #${id} (${property.name}). There are ${activeCount} active or upcoming reservation(s) assigned to this property.`
        );
      }
    }

    if (mode === 'delete') {
      const deletedMediaFilePaths = await pool.withTransaction(async (conn) => {
        const [locked] = await conn.query('SELECT id FROM properties WHERE id = ? FOR UPDATE', [id]);
        if (!locked.length) throw new NotFoundError(`Property #${id} was not found.`);
        return this.hardDeletePropertyCascade(conn, id);
      });
      this.removeDeletedPropertyMediaFiles(deletedMediaFilePaths);

      await AuditService.record({
        req,
        actorId: user?.id,
        actorEmail: user?.email,
        actorRole: user?.role,
        action: 'PROPERTY_DELETED',
        entityType: 'property',
        entityId: String(id),
        oldValues: { name: property.name, code: property.code },
        newValues: null,
      });

      return {
        action: 'DELETED',
        message: `Property "${property.name}" and all property-owned apartments, event spaces, and dependent records were permanently deleted. User accounts were preserved.`,
        data: null,
      };
    }

    await PropertiesRepository.update(id, {
      status: 'ARCHIVED',
      is_archived: true,
      updated_by: user?.id || null,
    });
    const updated = await PropertiesRepository.findById(id);

    await AuditService.record({
      req,
      actorId: user?.id,
      actorEmail: user?.email,
      actorRole: user?.role,
      action: 'PROPERTY_ARCHIVED',
      entityType: 'property',
      entityId: String(id),
      oldValues: { status: property.status, is_archived: property.is_archived },
      newValues: { status: 'ARCHIVED', is_archived: true },
    });

    return {
      action: 'ARCHIVED',
      message: `Property "${property.name}" has been archived and removed from public availability.`,
      data: updated,
    };
  }

  static async requestPropertyDeletion(propertyId, { reason = '', mode = 'delete' } = {}, user, req = null) {
    if (String(user?.role || '').toUpperCase() !== 'OWNER') {
      throw new ForbiddenError('Only an Owner may request property deletion.');
    }
    const property = await this.getPropertyById(propertyId);
    const normalizedMode = mode === 'archive' ? 'archive' : 'delete';
    const managers = await pool.query(
      `SELECT DISTINCT u.id, u.name, u.email
       FROM users u
       LEFT JOIN user_property_assignments upa ON upa.user_id = u.id AND upa.property_id = ?
       WHERE u.role = 'MANAGER' AND u.status = 'ACTIVE'
         AND (upa.id IS NOT NULL OR u.property_id = ? OR u.id = ?)
       ORDER BY u.id`,
      [propertyId, propertyId, property.created_by]
    );
    if (!managers.length) {
      throw new ConflictError('No active Property Manager is assigned to this property. Assign a manager before requesting deletion.');
    }

    const [existing] = await pool.query(
      `SELECT id FROM property_deletion_requests
       WHERE property_id = ? AND status = 'PENDING' LIMIT 1`, [propertyId]
    );
    if (existing) throw new ConflictError('A deletion request for this property is already pending.');

    const [result] = await pool.query(
      `INSERT INTO property_deletion_requests
       (property_id, requested_by_id, manager_id, mode, reason)
       VALUES (?, ?, ?, ?, ?)`,
      [propertyId, user.id, managers[0].id, normalizedMode, String(reason || '').trim() || null]
    );
    const requestId = result.insertId;
    for (const manager of managers) {
      await NotificationsService.dispatchNotification({
        recipientId: manager.id,
        propertyId,
        title: 'Property deletion request',
        message: `${property.name} has a deletion request awaiting your review.`,
        category: 'APPROVAL',
        priority: 'HIGH',
        sourceEntityType: 'property_deletion_request',
        sourceEntityId: requestId,
        linkUrl: `/app/properties?deletionRequest=${requestId}`,
        idempotencyKey: `property-deletion-request:${requestId}:${manager.id}`,
      });
    }
    await AuditService.record({ req, actorId: user.id, actorEmail: user.email, actorRole: user.role,
      action: 'PROPERTY_DELETION_REQUESTED', entityType: 'property_deletion_request', entityId: String(requestId),
      newValues: { propertyId, mode: normalizedMode, managerIds: managers.map((manager) => manager.id), reason: reason || null } });
    return { id: requestId, propertyId, status: 'PENDING', mode: normalizedMode, managers };
  }

  static async listPropertyDeletionRequests(user) {
    const role = String(user?.role || '').toUpperCase();
    if (!['OWNER', 'MANAGER'].includes(role)) throw new ForbiddenError('You are not authorized to view deletion requests.');
    const where = role === 'OWNER' ? 'r.requested_by_id = ?' : 'r.manager_id = ?';
    try {
      return await pool.query(
      `SELECT r.*, p.name AS property_name, p.code AS property_code,
              requester.name AS requester_name, manager.name AS manager_name,
              reviewer.name AS reviewer_name
       FROM property_deletion_requests r
       LEFT JOIN properties p ON p.id = r.property_id
       JOIN users requester ON requester.id = r.requested_by_id
       JOIN users manager ON manager.id = r.manager_id
       LEFT JOIN users reviewer ON reviewer.id = r.reviewed_by_id
       WHERE ${where} ORDER BY r.created_at DESC`, [user.id]
      );
    } catch (err) {
      if (isMissingRelationError(err)) return [];
      throw err;
    }
  }

  static async reviewPropertyDeletionRequest(requestId, { action = 'REJECTED', notes = '' } = {}, user, req = null) {
    const normalizedAction = String(action).toUpperCase();
    if (!['APPROVED', 'REJECTED'].includes(normalizedAction)) throw new ValidationError('Action must be APPROVED or REJECTED.');
    const rows = await pool.query('SELECT * FROM property_deletion_requests WHERE id = ? LIMIT 1', [requestId]);
    const request = rows[0];
    if (!request) throw new NotFoundError(`Deletion request #${requestId} was not found.`);
    if (Number(request.manager_id) !== Number(user.id)) throw new ForbiddenError('Only the assigned Property Manager may review this request.');
    if (request.status !== 'PENDING') throw new ConflictError(`Deletion request is already ${request.status.toLowerCase()}.`);

    if (normalizedAction === 'REJECTED') {
      await pool.query(`UPDATE property_deletion_requests SET status = 'REJECTED', reviewed_by_id = ?, review_notes = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ?`, [user.id, String(notes || '').trim() || null, requestId]);
    } else {
      if (!request.property_id) throw new ConflictError('The requested property no longer exists.');
      await this.archiveOrDeleteProperty(request.property_id, user, req, { mode: request.mode });
      await pool.query(`UPDATE property_deletion_requests SET status = 'APPROVED', reviewed_by_id = ?, review_notes = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ?`, [user.id, String(notes || '').trim() || null, requestId]);
    }
    await NotificationsService.dispatchNotification({
      recipientId: request.requested_by_id,
      propertyId: request.property_id,
      title: `Property deletion request ${normalizedAction.toLowerCase()}`,
      message: `Your property deletion request was ${normalizedAction.toLowerCase()} by the Property Manager.`,
      category: 'APPROVAL', priority: 'MEDIUM', sourceEntityType: 'property_deletion_request', sourceEntityId: requestId,
      linkUrl: '/app/properties', idempotencyKey: `property-deletion-review:${requestId}:${normalizedAction}`,
    });
    return { id: requestId, status: normalizedAction };
  }

  /**
   * Get units for property
   */
  static async getPropertyApartments(propertyId, user = null) {
    if (user) {
      await this.validatePropertyScope(user, propertyId);
    }
    await this.getPropertyById(propertyId);
    return PropertiesRepository.getApartmentsByPropertyId(propertyId);
  }

  // ─── Multiple Property Media Upload & Management ───────────────────
  static async uploadPropertyMedia(propertyId, mediaItems, user, req = null) {
    await this.validatePropertyScope(user, propertyId);
    await this.assertPropertyNotUnderReview(propertyId);
    await this.getPropertyById(propertyId);

    const items = Array.isArray(mediaItems) ? mediaItems : [mediaItems];
    if (items.length === 0) {
      throw new ValidationError('At least one media item must be provided.');
    }

    const uploadDir = path.resolve(__dirname, '../../../uploads/properties');
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }

    const createdAssets = [];
    const writtenPaths = [];
    if (!['MANAGER', 'OPERATIONS_MANAGER'].includes(String(user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Only an assigned operational user may upload property media.');
    }
    // All new media stays private until its submission is explicitly approved and published.
    const defaultPublished = 0;

    try {
      await pool.withTransaction(async (conn) => {
        const txQuery = async (sql, params = []) => {
          const [result] = await conn.query(sql, params);
          return result;
        };

        for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item.fileData) {
        throw new ValidationError(`Item #${i + 1}: fileData (base64) is required.`);
      }

      let mimeType = item.fileType || 'image/jpeg';
      let base64Content = item.fileData;

      if (item.fileData.startsWith('data:')) {
        const match = item.fileData.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.*)$/);
        if (match) {
          mimeType = match[1].toLowerCase();
          base64Content = match[2];
        }
      }

      if (!ALLOWED_MIME_TYPES.includes(mimeType)) {
        throw new ValidationError(`Item #${i + 1}: Invalid file type '${mimeType}'. Supported: JPEG, PNG, WebP.`);
      }

      const buffer = Buffer.from(base64Content, 'base64');
      if (buffer.length > MAX_IMAGE_SIZE_BYTES) {
        throw new ValidationError(`Item #${i + 1} exceeds 5MB size limit (${(buffer.length / (1024 * 1024)).toFixed(2)} MB).`);
      }

      // Magic byte validation:
      const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
      const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
      const isWebp = buffer.slice(0, 4).toString() === 'RIFF' && buffer.slice(8, 12).toString() === 'WEBP';

      if (!isJpeg && !isPng && !isWebp) {
        throw new ValidationError(`Item #${i + 1} file signature does not match valid JPEG, PNG, or WebP image content.`);
      }

      const ext = isPng ? 'png' : isWebp ? 'webp' : 'jpg';
      const cleanFileName = `prop_${propertyId}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`;
      const filePath = path.join(uploadDir, cleanFileName);
      fs.writeFileSync(filePath, buffer);
      writtenPaths.push(filePath);

      const category = VALID_CATEGORIES.includes(item.category) ? item.category : 'BUILDING_EXTERIOR';
      const isPrimary = item.isPrimary || item.is_cover || item.isCover ? 1 : 0;

      // If marked as primary cover, unset any existing primary cover for this property
      if (isPrimary) {
        await txQuery("UPDATE media_assets SET is_primary = FALSE WHERE entity_type = 'PROPERTY' AND entity_id = ?", [propertyId]);
      }

      const sql = `
        INSERT INTO media_assets 
          (entity_type, entity_id, category, file_path, file_name, file_url, file_data, mime_type, file_size_bytes, 
           caption, display_order, is_primary, is_published, uploaded_by)
        VALUES ('PROPERTY', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;
      const params = [
        propertyId,
        category,
        filePath,
        cleanFileName,
        `/uploads/properties/${cleanFileName}`,
        buffer,
        mimeType,
        buffer.length,
        item.caption || null,
        item.display_order !== undefined ? item.display_order : (item.displayOrder !== undefined ? item.displayOrder : i),
        isPrimary,
        defaultPublished,
        user?.id || null,
      ];

      const res = await txQuery(sql, params);
      const persistentUrl = `/api/v1/public/media/${res.insertId}`;
      await txQuery('UPDATE media_assets SET file_url = ? WHERE id = ?', [persistentUrl, res.insertId]);
      const inserted = await txQuery(
        'SELECT id, entity_type, entity_id, category, file_path, file_name, file_url, mime_type, file_size_bytes, caption, display_order, is_primary, is_representative, is_published, submission_id, uploaded_by, created_at, updated_at FROM media_assets WHERE id = ?',
        [res.insertId]
      );
      createdAssets.push(inserted[0]);
        }
      });
    } catch (error) {
      for (const filePath of writtenPaths) {
        try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch (_) { /* preserve original upload error */ }
      }
      throw error;
    }

    await AuditService.record({
      req,
      action: 'PROPERTY_MEDIA_UPLOADED',
      entityType: 'property_media',
      entityId: String(propertyId),
      newValues: { count: createdAssets.length, published: false },
    });

    return createdAssets;
  }

  static async getPropertyMedia(propertyId, user = null) {
    if (user) await this.validatePropertyScope(user, propertyId);
    let sql = "SELECT id, entity_type, entity_id, category, file_path, file_name, file_url, mime_type, file_size_bytes, caption, display_order, is_primary, is_representative, is_published, submission_id, uploaded_by, created_at, updated_at FROM media_assets WHERE entity_type = 'PROPERTY' AND entity_id = ?";
    const params = [propertyId];

    // Public / unauthenticated visitors only see published images
    const isInternal = user && ['SUPER_ADMIN', 'ADMIN', 'OWNER', 'OPERATIONS_MANAGER', 'MANAGER', 'RECEPTIONIST', 'STAFF'].includes(user.role);
    if (!isInternal) {
      sql += ' AND is_published = TRUE';
    }

    sql += ' ORDER BY is_primary DESC, display_order ASC, id ASC';
    return pool.query(sql, params);
  }

  static async setCoverImage(propertyId, mediaId, user, req = null) {
    await this.validatePropertyScope(user, propertyId);
    const media = await pool.query("SELECT * FROM media_assets WHERE id = ? AND entity_type = 'PROPERTY' AND entity_id = ?", [mediaId, propertyId]);
    if (media.length === 0) {
      throw new NotFoundError(`Media asset #${mediaId} not found on Property #${propertyId}.`);
    }

    await pool.query("UPDATE media_assets SET is_primary = 0 WHERE entity_type = 'PROPERTY' AND entity_id = ?", [propertyId]);
    await pool.query('UPDATE media_assets SET is_primary = 1 WHERE id = ?', [mediaId]);

    await AuditService.record({
      req,
      action: 'PROPERTY_COVER_IMAGE_SET',
      entityType: 'property_media',
      entityId: String(mediaId),
      newValues: { property_id: propertyId, is_primary: 1 },
    });

    return { message: 'Cover image updated successfully.' };
  }

  static async reorderPropertyMedia(propertyId, orderList, user, req = null) {
    await this.validatePropertyScope(user, propertyId);
    if (!Array.isArray(orderList)) {
      throw new ValidationError('orderList must be an array of { id, display_order }.');
    }

    for (const item of orderList) {
      if (item.id && item.display_order !== undefined) {
        await pool.query(
          "UPDATE media_assets SET display_order = ? WHERE id = ? AND entity_type = 'PROPERTY' AND entity_id = ?",
          [item.display_order, item.id, propertyId]
        );
      }
    }

    return this.getPropertyMedia(propertyId, user);
  }

  static async publishPropertyMedia(propertyId, mediaId, isPublished, user, req = null) {
    if (isPublished) {
      throw new ForbiddenError('Property media can only be published with its approved property submission.');
    }
    if (!['ADMIN', 'OWNER'].includes(String(user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Only an authorized reviewer may unpublish property media.');
    }
    await pool.query(
      "UPDATE media_assets SET is_published = ? WHERE id = ? AND entity_type = 'PROPERTY' AND entity_id = ?",
      [isPublished ? 1 : 0, mediaId, propertyId]
    );

    await AuditService.record({
      req,
      action: isPublished ? 'PROPERTY_MEDIA_PUBLISHED' : 'PROPERTY_MEDIA_UNPUBLISHED',
      entityType: 'property_media',
      entityId: String(mediaId),
      newValues: { property_id: propertyId, is_published: isPublished ? 1 : 0 },
    });

    return { message: `Media asset #${mediaId} publication status set to ${isPublished ? 'PUBLISHED' : 'UNPUBLISHED'}.` };
  }

  static async deletePropertyMedia(propertyId, mediaId, user, req = null) {
    await this.validatePropertyScope(user, propertyId);
    const media = await pool.query("SELECT * FROM media_assets WHERE id = ? AND entity_type = 'PROPERTY' AND entity_id = ?", [mediaId, propertyId]);
    if (media.length === 0) {
      throw new NotFoundError(`Media asset #${mediaId} not found.`);
    }

    const asset = media[0];
    if (asset.file_path && fs.existsSync(asset.file_path)) {
      try {
        fs.unlinkSync(asset.file_path);
      } catch (err) {
        console.warn(`Could not delete file ${asset.file_path}:`, err.message);
      }
    }

    await pool.query('DELETE FROM media_assets WHERE id = ?', [mediaId]);

    await AuditService.record({
      req,
      action: 'PROPERTY_MEDIA_DELETED',
      entityType: 'property_media',
      entityId: String(mediaId),
      oldValues: asset,
    });

    return { message: 'Media asset deleted successfully.' };
  }

  /**
   * Helper to invalidate approvals on material structural/unit/space edits
   */
  static async invalidatePropertyApproval(propertyId, reason = 'Material change to property or units') {
    const prop = await PropertiesRepository.findById(propertyId);
    if (prop && ['APPROVED', 'PUBLISHED'].includes(prop.status)) {
      await PropertiesRepository.update(propertyId, {
        status: 'DRAFT',
        admin_approved_at: null,
        admin_approved_by_id: null,
        owner_approved_at: null,
        owner_approved_by_id: null,
        published_at: null,
        published_by_id: null,
        rejection_reason: `Approval invalidated: ${reason}`,
      });
      await AuditService.record({
        action: 'PROPERTY_APPROVAL_INVALIDATED',
        entityType: 'property',
        entityId: String(propertyId),
        newValues: { status: 'DRAFT', reason },
      });
    }
  }

  /**
   * Complete 3-Level Property Hierarchy:
   * Level A: Property + Photos + Amenities + Environment
   * Level B: Apartments/Units + Unit Photos
   * Level C: Internal Spaces per Unit + Space Photos
   */
  /**
   * Save dynamic building amenities for a property (Maximum 7 amenities)
   */
  static async savePropertyAmenities(propertyId, amenitiesList, user, req = null, transactionConn = null, uploadPaths = [], skipScopeCheck = false) {
    if (user && !['MANAGER', 'OPERATIONS_MANAGER'].includes(String(user.role || '').toUpperCase())) {
      throw new ForbiddenError('Only an assigned operational user may manage property amenities.');
    }
    if (user && !skipScopeCheck) {
      await this.validatePropertyScope(user, propertyId);
      await this.assertPropertyNotUnderReview(propertyId);
    }
    if (!Array.isArray(amenitiesList)) {
      throw new ValidationError('Building amenities must be an array.');
    }
    if (amenitiesList.length > 7) {
      throw new ValidationError('Maximum of 7 building amenities allowed per property.');
    }

    const uploadDir = path.resolve(__dirname, '../../../uploads/amenities');
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }

    const processedList = [];
    for (let i = 0; i < amenitiesList.length; i++) {
      const item = { ...amenitiesList[i] };
      if (!item.name || !String(item.name).trim()) continue;

      let photoUrl = item.photo_url || item.photoUrl || null;
      let mediaAssetId = item.media_asset_id || item.mediaAssetId || null;

      // Handle base64 image upload if provided
      if (item.photoData) {
        let mimeType = item.fileType || 'image/jpeg';
        let base64Content = item.photoData;

        if (item.photoData.startsWith('data:')) {
          const match = item.photoData.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.*)$/);
          if (match) {
            mimeType = match[1].toLowerCase();
            base64Content = match[2];
          }
        }

        if (ALLOWED_MIME_TYPES.includes(mimeType)) {
          const buffer = Buffer.from(base64Content, 'base64');
          if (buffer.length <= MAX_IMAGE_SIZE_BYTES) {
            const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
            const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
            const isWebp = buffer.slice(0, 4).toString() === 'RIFF' && buffer.slice(8, 12).toString() === 'WEBP';

            if (isJpeg || isPng || isWebp) {
              const ext = isPng ? 'png' : isWebp ? 'webp' : 'jpg';
              const cleanFileName = `amenity_prop_${propertyId}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`;
              const filePath = path.join(uploadDir, cleanFileName);
              fs.writeFileSync(filePath, buffer);
              uploadPaths.push(filePath);
              photoUrl = `/uploads/amenities/${cleanFileName}`;

              const sql =
                `INSERT INTO media_assets 
                  (entity_type, entity_id, category, file_path, file_name, file_url, mime_type, file_size_bytes, caption, display_order, is_published, uploaded_by)
                 VALUES ('PROPERTY_AMENITY', ?, 'AMENITY', ?, ?, ?, ?, ?, ?, ?, 1, ?)`;
              const params =
                [propertyId, filePath, cleanFileName, photoUrl, mimeType, buffer.length, item.name, i, user?.id || null]
              const res = transactionConn
                ? (await transactionConn.query(sql, params))[0]
                : await pool.query(sql, params);
              mediaAssetId = res.insertId;
            }
          }
        }
      }

      processedList.push({
        name: String(item.name).trim(),
        description: item.description ? String(item.description).trim() : null,
        photo_url: photoUrl,
        media_asset_id: mediaAssetId,
        display_order: item.display_order !== undefined ? parseInt(item.display_order, 10) : i,
      });
    }

    const saved = await PropertiesRepository.savePropertyAmenities(propertyId, processedList, transactionConn);
    // Also synchronize legacy JSONB amenities with amenity names
    const updateSql = 'UPDATE properties SET amenities = ? WHERE id = ?';
    const updateParams = [JSON.stringify(processedList.map((a) => a.name)), propertyId];
    if (transactionConn) await transactionConn.query(updateSql, updateParams);
    else await pool.query(updateSql, updateParams);

    if (!transactionConn) await this.invalidatePropertyApproval(propertyId, 'Building amenities modified');
    return saved;
  }

  static async getPropertyAmenities(propertyId, user = null) {
    if (user) await this.validatePropertyScope(user, propertyId);
    return PropertiesRepository.getPropertyAmenities(propertyId);
  }

  static async getPropertyHierarchy(propertyId, user = null) {
    if (user) {
      await this.validatePropertyScope(user, propertyId);
    }
    const prop = await this.getPropertyById(propertyId, user);

    const isInternal = user && ['SUPER_ADMIN', 'ADMIN', 'OWNER', 'OPERATIONS_MANAGER', 'MANAGER', 'RECEPTIONIST', 'STAFF'].includes(user.role);

    // Fetch dynamic building amenities
    const buildingAmenities = await PropertiesRepository.getPropertyAmenities(propertyId);

    // Level A Media: Property photos
    let propMediaSql = "SELECT * FROM media_assets WHERE entity_type = 'PROPERTY' AND entity_id = ?";
    if (!isInternal) {
      propMediaSql += ' AND is_published = TRUE';
    }
    propMediaSql += ' ORDER BY is_primary DESC, display_order ASC, id ASC';
    const propertyMedia = await pool.query(propMediaSql, [propertyId]);

    // Level B: Apartments/Units
    const apartments = await PropertiesRepository.getApartmentsByPropertyId(propertyId);
    const eventSpaces = await pool.query(
      `SELECT es.*, (SELECT COUNT(*) FROM media_assets m WHERE m.entity_type = 'EVENT_SPACE' AND m.event_space_id = es.id) AS photo_count
       FROM event_spaces es WHERE es.property_id = ? ORDER BY es.id ASC`, [propertyId]
    );
    for (const space of eventSpaces) {
      let mediaSql = `SELECT * FROM media_assets WHERE entity_type = 'EVENT_SPACE' AND event_space_id = ?`;
      if (!isInternal) mediaSql += ' AND is_published = TRUE';
      mediaSql += ' ORDER BY is_primary DESC, display_order ASC, id ASC';
      space.photos = await pool.query(mediaSql, [space.id]);
    }
    const apartmentIds = apartments.map((a) => a.id);

    let apartmentMediaMap = {};
    let internalSpacesMap = {};
    let spaceMediaMap = {};
    let aptAmenitiesMap = {};

    if (apartmentIds.length > 0) {
      const aptPlaceholders = apartmentIds.map(() => '?').join(', ');

      // Level B Media: Apartment photos
      let aptMediaSql = `SELECT * FROM media_assets WHERE entity_type = 'APARTMENT' AND entity_id IN (${aptPlaceholders})`;
      if (!isInternal) {
        aptMediaSql += ' AND is_published = TRUE';
      }
      aptMediaSql += ' ORDER BY is_primary DESC, display_order ASC, id ASC';
      const aptMediaRows = await pool.query(aptMediaSql, apartmentIds);
      for (const m of aptMediaRows) {
        if (!apartmentMediaMap[m.entity_id]) apartmentMediaMap[m.entity_id] = [];
        apartmentMediaMap[m.entity_id].push(m);
      }

      // Apartment dynamic amenities
      const aptAmenityRows = await pool.query(
        `SELECT * FROM apartment_amenities WHERE apartment_id IN (${aptPlaceholders}) ORDER BY display_order ASC, id ASC`,
        apartmentIds
      );
      for (const a of aptAmenityRows) {
        if (!aptAmenitiesMap[a.apartment_id]) aptAmenitiesMap[a.apartment_id] = [];
        aptAmenitiesMap[a.apartment_id].push(a);
      }

      // Level C: Internal Spaces
      const spaceRows = await pool.query(
        `SELECT s.*, 
                (SELECT COUNT(*) FROM media_assets m WHERE m.internal_space_id = s.id) AS photo_count
         FROM apartment_internal_spaces s
         WHERE s.apartment_id IN (${aptPlaceholders})
         ORDER BY s.display_order ASC, s.id ASC`,
        apartmentIds
      );

      const spaceIds = spaceRows.map((s) => s.id);
      if (spaceIds.length > 0) {
        const spacePlaceholders = spaceIds.map(() => '?').join(', ');
        let spaceMediaSql = `SELECT * FROM media_assets WHERE internal_space_id IN (${spacePlaceholders})`;
        if (!isInternal) {
          spaceMediaSql += ' AND is_published = TRUE';
        }
        spaceMediaSql += ' ORDER BY is_primary DESC, display_order ASC, id ASC';
        const spaceMediaRows = await pool.query(spaceMediaSql, spaceIds);
        for (const m of spaceMediaRows) {
          if (!spaceMediaMap[m.internal_space_id]) spaceMediaMap[m.internal_space_id] = [];
          spaceMediaMap[m.internal_space_id].push(m);
        }
      }

      for (const s of spaceRows) {
        const parsedSpace = {
          ...s,
          amenities: typeof s.amenities === 'string' ? JSON.parse(s.amenities || '[]') : (s.amenities || []),
          photos: spaceMediaMap[s.id] || [],
        };
        if (!internalSpacesMap[s.apartment_id]) internalSpacesMap[s.apartment_id] = [];
        internalSpacesMap[s.apartment_id].push(parsedSpace);
      }
    }

    const assembledApartments = apartments.map((a) => {
      const primaryPhoto = (apartmentMediaMap[a.id] || []).find((p) => p.is_primary) || (apartmentMediaMap[a.id] || [])[0] || null;
      return {
        ...a,
        apartment_code: a.apartment_code || a.unit_number,
        main_photo: primaryPhoto ? primaryPhoto.file_url : null,
        amenities: typeof a.amenities === 'string' ? JSON.parse(a.amenities || '[]') : (a.amenities || []),
        apartment_amenities: aptAmenitiesMap[a.id] || [],
        photos: apartmentMediaMap[a.id] || [],
        internal_spaces: internalSpacesMap[a.id] || [],
      };
    });

    const primaryPropPhoto = (propertyMedia || []).find((p) => p.is_primary) || (propertyMedia || [])[0] || null;

    return {
      ...prop,
      main_photo: primaryPropPhoto ? primaryPropPhoto.file_url : null,
      building_amenities: buildingAmenities,
      amenities: typeof prop.amenities === 'string' ? JSON.parse(prop.amenities || '[]') : (prop.amenities || []),
      photos: propertyMedia,
      apartments: assembledApartments,
      event_spaces: eventSpaces,
    };
  }

  /**
   * Submit property for dual-review executive approval
   */
  static async submitForApproval(propertyId, user, req = null) {
    if (String(user?.role || '').toUpperCase() !== 'MANAGER') {
      throw new ForbiddenError('Only the responsible Manager may submit new property onboarding for review.');
    }
    await this.validatePropertyScope(user, propertyId);
    const prop = await this.getPropertyById(propertyId);

    const hierarchySnapshot = await this.getPropertyHierarchy(propertyId, user);
    const isEventVenue = hierarchySnapshot.property_type === 'EVENT_VENUE';
    if (!isEventVenue && hierarchySnapshot.property_type !== 'MIXED_USE' && (!Array.isArray(hierarchySnapshot.apartments) || hierarchySnapshot.apartments.length === 0)) {
      throw new ConflictError('Add at least one apartment before submitting property onboarding for review.');
    }
    if ((isEventVenue || hierarchySnapshot.property_type === 'MIXED_USE') && (!Array.isArray(hierarchySnapshot.event_spaces) || hierarchySnapshot.event_spaces.length === 0)) {
      throw new ConflictError('Add at least one event space before submitting property onboarding for review.');
    }
    if (!Array.isArray(hierarchySnapshot.photos) || hierarchySnapshot.photos.length === 0) {
      throw new ConflictError('Upload at least one property photo before submitting onboarding for review.');
    }
    if (!Array.isArray(hierarchySnapshot.building_amenities) || hierarchySnapshot.building_amenities.length === 0) {
      const legacyAmenities = Array.isArray(hierarchySnapshot.amenities)
        ? hierarchySnapshot.amenities
        : (typeof hierarchySnapshot.amenities === 'string' ? hierarchySnapshot.amenities.split(',').map((item) => item.trim()).filter(Boolean) : []);
      if (legacyAmenities.length === 0) {
        throw new ConflictError('Add at least one property amenity before submitting onboarding for review.');
      }
    }
    const PropertySubmissionsService = require('./propertySubmissions.service');
    // A draft is created first. The wizard calls this endpoint only after the
    // required apartments, amenities, and property media are present.
    let submission = await PropertySubmissionsService.refreshPendingPropertySubmission({
      propertyId,
      contentSnapshot: hierarchySnapshot,
      user,
    });
    if (!submission) {
      await PropertiesRepository.update(propertyId, {
        status: 'PENDING_APPROVAL',
        approval_status: 'PENDING_OWNER_APPROVAL',
        rejection_reason: null,
        updated_by: user?.id || null,
      });
      submission = await PropertySubmissionsService.createSubmission({
        propertyId,
        submissionType: prop.published_at ? 'CONTENT_UPDATE' : 'NEW_PROPERTY',
        contentSnapshot: hierarchySnapshot,
        user,
        req,
      });
    }

    await AuditService.record({
      req,
      actorId: user?.id,
      actorEmail: user?.email,
      actorRole: user?.role,
      action: 'PROPERTY_SUBMITTED_FOR_APPROVAL',
      entityType: 'property',
      entityId: String(propertyId),
      newValues: {
        status: 'PENDING_APPROVAL',
        submissionId: submission.id,
        submissionCode: submission.submission_code,
      },
    });

    return {
      property: await this.getPropertyById(propertyId, user),
      submission,
    };
  }
}

module.exports = PropertiesService;
