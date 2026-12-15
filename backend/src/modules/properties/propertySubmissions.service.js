const pool = require('../../db/pool');
const auditService = require('../../core/audit/audit.service');
const NotificationsService = require('../notifications/notifications.service');
const ChatService = require('../chat/chat.service');
const BusinessEventsService = require('../businessEvents/businessEvents.service');
const { ValidationError, ForbiddenError, NotFoundError, ConflictError } = require('../../core/errors/apiError');

async function assertSubmissionScope(user, propertyId) {
  const role = String(user?.role || '').toUpperCase();
  // Owners are executive reviewers for the whole portfolio; operational
  // assignments must not block the Owner stage of the approval workflow.
  if (['ADMIN', 'SUPER_ADMIN', 'OWNER'].includes(role)) return;
  if (role === 'MANAGER' && !user.propertyId) return;
  if (!user?.id) throw new ForbiddenError('A property assignment is required to access this submission.');
  const rows = await pool.query(
    `SELECT 1 FROM user_property_assignments WHERE user_id = ? AND property_id = ?
     UNION ALL SELECT 1 FROM users WHERE id = ? AND property_id = ?
     ${role === 'MANAGER' ? 'UNION ALL SELECT 1 FROM properties WHERE id = ? AND created_by = ?' : ''}
     LIMIT 1`,
    role === 'MANAGER'
      ? [user.id, propertyId, user.id, propertyId, propertyId, user.id]
      : [user.id, propertyId, user.id, propertyId]
  );
  if (!rows.length) throw new ForbiddenError('You are not assigned to this property submission.');
}

class PropertySubmissionsService {
  static async getAdminStageState(conn) {
    const [rows] = await conn.query(
      `SELECT id FROM users
       WHERE role = 'ADMIN' AND status = 'ACTIVE'
         AND COALESCE(profile_completed, FALSE) = TRUE
         AND COALESCE(needs_onboarding, FALSE) = FALSE
       ORDER BY id ASC LIMIT 1`
    );
    return { required: rows.length > 0, reviewerId: rows[0]?.id || null };
  }

  static async getOperationsStageState(conn) {
    const [rows] = await conn.query(
      `SELECT id FROM users
       WHERE role IN ('OPERATIONS_MANAGER', 'MANAGER') AND status = 'ACTIVE'
         AND COALESCE(profile_completed, FALSE) = TRUE
         AND COALESCE(needs_onboarding, FALSE) = FALSE
       ORDER BY id ASC LIMIT 1`
    );
    return { required: rows.length > 0, reviewerId: rows[0]?.id || null };
  }

  static async assertPropertyOnboardingComplete(conn, propertyId) {
    const [propertyRows] = await conn.query('SELECT amenities, property_type FROM properties WHERE id = ? LIMIT 1', [propertyId]);
    if (!propertyRows.length) throw new NotFoundError(`Property #${propertyId} does not exist.`);
    const [apartmentRows] = await conn.query('SELECT COUNT(*) AS total FROM apartments WHERE property_id = ?', [propertyId]);
    const [eventSpaceRows] = await conn.query('SELECT COUNT(*) AS total FROM event_spaces WHERE property_id = ? AND status <> \'INACTIVE\'', [propertyId]);
    const [photoRows] = await conn.query(
      "SELECT COUNT(*) AS total FROM media_assets WHERE entity_type = 'PROPERTY' AND entity_id = ?",
      [propertyId]
    );
    const [amenityRows] = await conn.query('SELECT COUNT(*) AS total FROM property_amenities WHERE property_id = ?', [propertyId]);
    let legacyAmenities = propertyRows[0].amenities || [];
    if (typeof legacyAmenities === 'string') {
      try { legacyAmenities = JSON.parse(legacyAmenities); } catch { legacyAmenities = legacyAmenities.split(',').map((x) => x.trim()).filter(Boolean); }
    }
    const propertyType = propertyRows[0].property_type || 'ACCOMMODATION';
    if (propertyType === 'EVENT_VENUE' && Number(eventSpaceRows[0]?.total || 0) < 1) {
      throw new ConflictError('Add at least one event space before submitting property onboarding for review.');
    }
    if (propertyType !== 'EVENT_VENUE' && Number(apartmentRows[0]?.total || 0) < 1) {
      throw new ConflictError('Add at least one apartment before submitting property onboarding for review.');
    }
    if (propertyType === 'MIXED_USE' && Number(eventSpaceRows[0]?.total || 0) < 1) {
      throw new ConflictError('Add at least one event space for a mixed-use property before submitting onboarding.');
    }
    if (Number(photoRows[0]?.total || 0) < 1) {
      throw new ConflictError('Upload at least one property photo before submitting onboarding for review.');
    }
    if (Number(amenityRows[0]?.total || 0) < 1 && (!Array.isArray(legacyAmenities) || legacyAmenities.length < 1)) {
      throw new ConflictError('Add at least one property amenity before submitting onboarding for review.');
    }
  }

  static async refreshPendingPropertySubmission({ propertyId, contentSnapshot, user }) {
    const rows = await pool.query(
      `SELECT id FROM property_submissions
       WHERE property_id = ? AND entity_type = 'PROPERTY'
         AND submission_type = 'NEW_PROPERTY'
         AND status IN ('PENDING_OWNER_APPROVAL', 'PENDING_ADMIN_APPROVAL', 'PENDING_OPS_APPROVAL', 'SUBMITTED', 'IN_REVIEW')
       ORDER BY id DESC LIMIT 1`,
      [propertyId]
    );
    if (!rows.length) return null;
    const id = rows[0].id;
    await pool.query(
      'UPDATE property_submissions SET content_snapshot = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [JSON.stringify(contentSnapshot || {}), id]
    );
    await pool.query(
      `UPDATE media_assets SET submission_id = ?, is_published = 0
       WHERE (entity_type = 'PROPERTY' AND entity_id = ?)
          OR (entity_type = 'EVENT_SPACE' AND event_space_id IN (
            SELECT id FROM event_spaces WHERE property_id = ?
          ))`,
      [id, propertyId, propertyId]
    );
    return this.getSubmissionById(id, user);
  }

  static async deliverBusinessEvent(event) {
    const payload = typeof event.payload === 'string' ? JSON.parse(event.payload || '{}') : (event.payload || {});
    const submission = await this.getSubmissionById(Number(payload.submissionId), null);
    if (!submission) throw new NotFoundError(`Submission #${payload.submissionId} not found for business event.`);
    const isApartment = submission.entity_type === 'APARTMENT';
    const propertyName = submission.property_name || `Property #${submission.property_id}`;
    const apartmentName = submission.apartment_name
      ? `${submission.apartment_name}${submission.apartment_number ? ` (#${submission.apartment_number})` : ''}`
      : null;
    const eventType = String(event.event_type || '').toUpperCase();
    const submitterName = submission.submitted_by_name || 'Submitting Manager';
    const subject = isApartment ? `${propertyName} — ${apartmentName || 'Apartment Unit'}` : propertyName;
    const recipients = new Map();
    const addRecipients = async (roleSql, params = []) => {
      const rows = await pool.query(
        `SELECT u.id FROM users u WHERE u.status = 'ACTIVE' AND ${roleSql}`,
        params
      );
      rows.forEach((row) => recipients.set(Number(row.id), row));
    };

    if (submission.submitted_by_id) {
      const rows = await pool.query('SELECT id FROM users WHERE id = ? AND status = \'ACTIVE\'', [submission.submitted_by_id]);
      rows.forEach((row) => recipients.set(Number(row.id), row));
    }
    const assignedReviewerPredicate = `(
      u.property_id = ? OR EXISTS (
        SELECT 1 FROM user_property_assignments upa
        WHERE upa.user_id = u.id AND upa.property_id = ?
      )
    )`;
    const ownerReviewerPredicate = `u.role = 'OWNER'`;
    if (eventType === 'PROPERTY_SUBMITTED_FOR_APPROVAL' || eventType === 'APARTMENT_SUBMITTED_FOR_APPROVAL') {
      await addRecipients(ownerReviewerPredicate, []);
      await addRecipients("role = 'ADMIN'", []);
      await addRecipients(`role = 'OPERATIONS_MANAGER' AND ${assignedReviewerPredicate}`, [submission.property_id, submission.property_id]);
    } else if (eventType === 'PROPERTY_APPROVED_BY_OWNER' || eventType === 'APARTMENT_APPROVED_BY_OWNER') {
      const [adminRows] = await pool.query("SELECT id FROM users WHERE role = 'ADMIN' AND status = 'ACTIVE' LIMIT 1");
      if (adminRows.length) await addRecipients("role = 'ADMIN'", []);
      else await addRecipients(`role = 'OPERATIONS_MANAGER' AND ${assignedReviewerPredicate}`, [submission.property_id, submission.property_id]);
    } else if (eventType.endsWith('_APPROVED_BY_ADMIN')) {
      await addRecipients(`role = 'OPERATIONS_MANAGER' AND ${assignedReviewerPredicate}`, [submission.property_id, submission.property_id]);
    } else if (eventType.endsWith('_APPROVED_BY_OPERATIONS_MANAGER')) {
      await addRecipients(`role IN ('OWNER', 'ADMIN') AND ${assignedReviewerPredicate}`, [submission.property_id, submission.property_id]);
    } else if (eventType.endsWith('_REJECTED') || eventType.endsWith('_CHANGES_REQUESTED')) {
      await addRecipients(`role IN ('OWNER', 'OPERATIONS_MANAGER') AND ${assignedReviewerPredicate}`, [submission.property_id, submission.property_id]);
    } else if (eventType.endsWith('_PUBLISHED')) {
      await addRecipients(`role IN ('OWNER', 'OPERATIONS_MANAGER') AND ${assignedReviewerPredicate}`, [submission.property_id, submission.property_id]);
    }

    const title = eventType === 'PROPERTY_SUBMITTED_FOR_APPROVAL'
      ? 'NEW PROPERTY APPROVAL REQUIRED'
      : eventType === 'APARTMENT_SUBMITTED_FOR_APPROVAL'
        ? 'NEW APARTMENT APPROVAL NEEDED — REVIEW BEFORE PUBLISHING'
        : eventType.endsWith('_APPROVED_BY_OWNER')
          ? `${isApartment ? 'APARTMENT' : 'PROPERTY'} APPROVAL REQUIRED — ${eventType.includes('ADMIN') ? 'ADMIN' : 'OPERATIONS'} REVIEW`
          : eventType.endsWith('_APPROVED_BY_ADMIN')
            ? `${isApartment ? 'APARTMENT' : 'PROPERTY'} APPROVAL REQUIRED — OPERATIONS REVIEW`
          : eventType.endsWith('_APPROVED_BY_OPERATIONS_MANAGER')
            ? `${isApartment ? 'APARTMENT' : 'PROPERTY'} APPROVED — AWAITING PUBLICATION`
            : eventType.endsWith('_REJECTED')
              ? `${isApartment ? 'APARTMENT' : 'PROPERTY'} SUBMISSION REJECTED`
              : eventType.endsWith('_CHANGES_REQUESTED')
                ? `${isApartment ? 'APARTMENT' : 'PROPERTY'} CHANGES REQUESTED`
                : `${isApartment ? 'APARTMENT' : 'PROPERTY'} PUBLISHED`;
    const decisionReason = payload.decisionNotes || submission.property_rejection_reason || submission.owner_decision_notes || submission.ops_decision_notes;
    const description = `${subject} · Submitted by ${submitterName} · ${new Date(submission.submitted_at || Date.now()).toLocaleString('en-NG')} · Status: ${submission.status}${decisionReason ? ` · Reason: ${decisionReason}` : ''}`;
    const actionRequired = !eventType.endsWith('_PUBLISHED') && !eventType.endsWith('_REJECTED');
    for (const recipientId of recipients.keys()) {
      await NotificationsService.dispatchNotification({
        recipientId,
        propertyId: submission.property_id,
        title,
        message: `${description}${actionRequired ? ' · Action required: review the submission.' : ''}`,
        category: 'APPROVAL',
        priority: actionRequired ? 'CRITICAL' : 'HIGH',
        sourceEntityType: 'property_submission',
        sourceEntityId: String(submission.id),
        linkUrl: `/app/approvals?submission=${submission.id}`,
        idempotencyKey: `${event.event_key}:notification:${recipientId}`,
      });
    }
    if (eventType.endsWith('_PUBLISHED') || eventType.endsWith('_REJECTED')) {
      await pool.query(
        `UPDATE notifications SET resolved_at = CURRENT_TIMESTAMP
         WHERE source_entity_type = 'property_submission' AND source_entity_id = ? AND resolved_at IS NULL`,
        [String(submission.id)]
      );
    }

    const proposedRate = submission.content_snapshot?.entered_rate_per_night ?? submission.content_snapshot?.rate_per_night ?? null;
    await ChatService.notifyManagementGroupOnSubmission({
      submission,
      propertyName,
      apartmentName,
      submittedByUser: {
        id: submission.submitted_by_id,
        name: submitterName,
        role: submission.submitted_by_role || 'MANAGER',
      },
      eventType: eventType === 'PROPERTY_SUBMITTED_FOR_APPROVAL' || eventType === 'APARTMENT_SUBMITTED_FOR_APPROVAL'
        ? 'SUBMITTED'
        : eventType.endsWith('_APPROVED_BY_OWNER') ? 'PENDING_ADMIN_APPROVAL'
          : eventType.endsWith('_APPROVED_BY_ADMIN') ? 'PENDING_OPS_APPROVAL'
          : eventType.endsWith('_APPROVED_BY_OPERATIONS_MANAGER') ? 'APPROVED'
            : eventType.endsWith('_PUBLISHED') ? 'PUBLISHED'
              : eventType.endsWith('_CHANGES_REQUESTED') ? 'CHANGES_REQUESTED' : 'REJECTED',
      proposedRate,
      eventKey: event.event_key,
    });
  }

  /**
   * Create a new property or apartment submission & notify Owner + Operations Manager
   */
  static async createSubmission({
    propertyId,
    apartmentId = null,
    entityType = null,
    submissionType = 'CONTENT_UPDATE',
    contentSnapshot = {},
    mediaAssetIds = [],
    user,
    req = null,
    transactionConn = null,
    deferDelivery = false,
  }) {
    if (!propertyId) {
      throw new ValidationError('Property ID is required.');
    }

    const resolvedEntityType = entityType || (apartmentId ? 'APARTMENT' : 'PROPERTY');
    const validTypes = ['NEW_PROPERTY', 'NEW_APARTMENT', 'CONTENT_UPDATE', 'PHOTO_UPDATE', 'PRICE_UPDATE'];
    if (!validTypes.includes(submissionType)) {
      throw new ValidationError(`Invalid submission type: ${submissionType}`);
    }
    const submitterRole = String(user?.role || '').toUpperCase();
    if (!['MANAGER', 'OPERATIONS_MANAGER'].includes(submitterRole)) {
      throw new ForbiddenError('Only a Manager or assigned Operations Manager may submit property changes.');
    }
    if (submissionType === 'NEW_PROPERTY' && submitterRole !== 'MANAGER') {
      throw new ForbiddenError('Only a Manager may submit new property onboarding.');
    }

    const snapshotJson = typeof contentSnapshot === 'string' ? contentSnapshot : JSON.stringify(contentSnapshot || {});
    const createRecord = async (conn) => {
      const [props] = await conn.query('SELECT id, created_by FROM properties WHERE id = ? FOR UPDATE', [propertyId]);
      if (!props.length) throw new NotFoundError(`Property #${propertyId} does not exist.`);
      await assertSubmissionScope(user, propertyId);

      if (submissionType === 'NEW_PROPERTY') {
        await this.assertPropertyOnboardingComplete(conn, propertyId);
      }

      if (submissionType === 'NEW_PROPERTY') {
        const [existing] = await conn.query(
          `SELECT id, submission_code, version_number FROM property_submissions
           WHERE property_id = ? AND entity_type = 'PROPERTY' AND submission_type = 'NEW_PROPERTY'
             AND status IN ('PENDING_OWNER_APPROVAL', 'PENDING_OPS_APPROVAL', 'SUBMITTED', 'IN_REVIEW')
           ORDER BY id DESC LIMIT 1`,
          [propertyId]
        );
        if (existing.length) return { ...existing[0], reused: true };
      }

      const [maxVersionRows] = await conn.query(
        'SELECT MAX(version_number) AS max_ver FROM property_submissions WHERE property_id = ?',
        [propertyId]
      );
      const versionNumber = (maxVersionRows[0]?.max_ver || 0) + 1;
      const prefix = resolvedEntityType === 'APARTMENT' ? 'BFA-APT' : 'BFA-SUB';
      const submissionCode = `${prefix}-${propertyId}-V${versionNumber}-${Date.now().toString(36).toUpperCase()}`;
      // Determine reviewer requirements when the submission is created so
      // future uploads inherit the same onboarding exemption as the current
      // workflow. Uninitiated reviewer stages are recorded as SKIPPED from
      // the start instead of being reintroduced as PENDING.
      const adminStage = await this.getAdminStageState(conn);
      const opsStage = await this.getOperationsStageState(conn);
      const [result] = await conn.query(
        `INSERT INTO property_submissions (
          submission_code, property_id, apartment_id, entity_type, version_number, document_version,
          submission_type, status, content_snapshot, submitted_by_id, submitted_at,
          admin_review_status, owner_review_status, ops_review_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING_OWNER_APPROVAL', ?, ?, NOW(), ?, ?, ?)`,
        [submissionCode, propertyId, apartmentId || null, resolvedEntityType, versionNumber, versionNumber, submissionType, snapshotJson, user.id,
          adminStage.required ? 'PENDING' : 'SKIPPED', 'PENDING', opsStage.required ? 'PENDING' : 'SKIPPED']
      );
      const submissionId = result.insertId;

      if (submissionType === 'NEW_PROPERTY') {
        await conn.query(
          `UPDATE media_assets SET submission_id = ?, is_published = 0
           WHERE (entity_type = 'PROPERTY' AND entity_id = ?)
              OR (entity_type = 'EVENT_SPACE' AND event_space_id IN (
                SELECT id FROM event_spaces WHERE property_id = ?
              ))`,
          [submissionId, propertyId, propertyId]
        );
      }

      if (submissionType !== 'NEW_PROPERTY' && Array.isArray(mediaAssetIds) && mediaAssetIds.length > 0) {
        for (const mediaId of mediaAssetIds) {
          await conn.query(
            `UPDATE media_assets SET submission_id = ?, is_published = 0
             WHERE id = ? AND entity_type = ? AND entity_id = ?`,
            [submissionId, mediaId, resolvedEntityType, resolvedEntityType === 'APARTMENT' ? apartmentId : propertyId]
          );
        }
      }

      const eventEntityName = resolvedEntityType === 'APARTMENT' ? 'APARTMENT' : 'PROPERTY';
      await BusinessEventsService.enqueue(conn, {
        eventKey: `${eventEntityName}_SUBMISSION_CREATED:${submissionId}`,
        eventType: `${eventEntityName}_SUBMITTED_FOR_APPROVAL`,
        ownerModule: resolvedEntityType === 'APARTMENT' ? 'apartments' : 'properties',
        entityType: 'property_submission',
        entityId: submissionId,
        propertyId,
        actorUserId: user.id,
        payload: { submissionId },
      });
      return { id: submissionId, submissionCode, versionNumber, reused: false };
    };

    const createdRecord = transactionConn
      ? await createRecord(transactionConn)
      : await pool.withTransaction(createRecord);
    const created = transactionConn && deferDelivery
      ? createdRecord
      : await this.getSubmissionById(createdRecord.id, user);

    if (!transactionConn || !deferDelivery) await BusinessEventsService.processPending({ limit: 20 });

    if (!transactionConn) {
      await auditService.log({
        actorId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        action: 'PROPERTY_SUBMISSION_CREATED',
        entityType: 'property_submission',
        entityId: String(createdRecord.id),
        newValues: {
          submissionCode: createdRecord.submissionCode || created.submission_code,
          propertyId,
          apartmentId,
          entityType: resolvedEntityType,
          versionNumber: createdRecord.versionNumber || created.version_number,
          submissionType,
          status: 'PENDING_OWNER_APPROVAL',
          reused: Boolean(createdRecord.reused),
        },
        requestId: req?.id,
        ipAddress: req?.ip,
      });
    }

    return created;
  }

  /**
   * List submissions with property scoping and entity/status filters
   */
  static async listSubmissions(query = {}, user) {
    let sql = `
      SELECT 
        s.*,
        p.name AS property_name,
        p.code AS property_code,
        a.unit_name AS apartment_name,
        a.unit_number AS apartment_number,
        a.entered_rate_per_night,
        a.approved_rate_per_night,
        a.pricing_status,
        u.name AS submitted_by_name,
        u.role AS submitted_by_role,
        p.rejection_reason AS property_rejection_reason,
        owner_u.name AS owner_reviewed_by_name,
        ops_u.name AS ops_reviewed_by_name,
        pub_u.name AS published_by_name,
        COALESCE(
          (SELECT file_url FROM media_assets WHERE submission_id = s.id ORDER BY is_primary DESC, id ASC LIMIT 1),
          (SELECT file_url FROM media_assets WHERE entity_type = COALESCE(s.entity_type, 'PROPERTY') AND entity_id = COALESCE(s.apartment_id, s.property_id) ORDER BY is_primary DESC, id ASC LIMIT 1)
        ) AS main_photo_url,
        COALESCE(
          (SELECT file_data FROM media_assets WHERE submission_id = s.id ORDER BY is_primary DESC, id ASC LIMIT 1),
          (SELECT file_data FROM media_assets WHERE entity_type = COALESCE(s.entity_type, 'PROPERTY') AND entity_id = COALESCE(s.apartment_id, s.property_id) ORDER BY is_primary DESC, id ASC LIMIT 1)
        ) AS main_photo_data,
        COALESCE(
          (SELECT mime_type FROM media_assets WHERE submission_id = s.id ORDER BY is_primary DESC, id ASC LIMIT 1),
          (SELECT mime_type FROM media_assets WHERE entity_type = COALESCE(s.entity_type, 'PROPERTY') AND entity_id = COALESCE(s.apartment_id, s.property_id) ORDER BY is_primary DESC, id ASC LIMIT 1)
        ) AS main_photo_mime,
        (SELECT COUNT(*) FROM property_review_comments c WHERE c.submission_id = s.id) AS comments_count
      FROM property_submissions s
      JOIN properties p ON s.property_id = p.id
      LEFT JOIN apartments a ON s.apartment_id = a.id
      JOIN users u ON s.submitted_by_id = u.id
      LEFT JOIN users owner_u ON s.owner_reviewed_by_id = owner_u.id
      LEFT JOIN users ops_u ON s.ops_reviewed_by_id = ops_u.id
      LEFT JOIN users pub_u ON s.published_by_id = pub_u.id
      WHERE 1=1
    `;
    const params = [];

    const role = String(user?.role || '').toUpperCase();
    if (user && !['ADMIN', 'SUPER_ADMIN', 'OWNER'].includes(role) && !(role === 'MANAGER' && !user.propertyId)) {
      sql += ` AND (
        s.property_id = (SELECT u.property_id FROM users u WHERE u.id = ?)
        OR EXISTS (SELECT 1 FROM user_property_assignments upa WHERE upa.user_id = ? AND upa.property_id = s.property_id)
        ${role === 'MANAGER' ? 'OR p.created_by = ?' : ''}
      )`;
      params.push(user.id, user.id);
      if (role === 'MANAGER') params.push(user.id);
    }
    if (query.propertyId && query.propertyId !== 'all') {
      sql += ' AND s.property_id = ?';
      params.push(parseInt(query.propertyId, 10));
    }

    if (query.entityType && query.entityType !== 'ALL') {
      sql += ' AND s.entity_type = ?';
      params.push(query.entityType);
    }

    if (query.status && query.status !== 'ALL') {
      sql += ' AND s.status = ?';
      params.push(query.status);
    }

    sql += ' ORDER BY s.id DESC';

    const rows = await pool.query(sql, params);
    return rows.map((r) => {
      const { main_photo_data: photoData, main_photo_mime: photoMime, ...safeRow } = r;
      const preview = photoData
        ? `data:${photoMime || 'image/jpeg'};base64,${(Buffer.isBuffer(photoData) ? photoData : Buffer.from(photoData)).toString('base64')}`
        : null;
      return {
      ...safeRow,
      main_photo_preview_url: preview,
      content_snapshot: typeof r.content_snapshot === 'string'
        ? (() => { try { return JSON.parse(r.content_snapshot || '{}'); } catch { return {}; } })()
        : (r.content_snapshot || {}),
      };
    });
  }

  /**
   * Get single submission by ID with comments and linked media
   */
  static async getSubmissionById(id, user = null) {
    const rows = await pool.query(
      `SELECT 
        s.*,
        p.name AS property_name,
        p.code AS property_code,
        a.unit_name AS apartment_name,
        a.unit_number AS apartment_number,
        u.name AS submitted_by_name,
        u.role AS submitted_by_role,
        p.rejection_reason AS property_rejection_reason,
        owner_u.name AS owner_reviewed_by_name,
        ops_u.name AS ops_reviewed_by_name,
        pub_u.name AS published_by_name
      FROM property_submissions s
      JOIN properties p ON s.property_id = p.id
      LEFT JOIN apartments a ON s.apartment_id = a.id
      JOIN users u ON s.submitted_by_id = u.id
      LEFT JOIN users owner_u ON s.owner_reviewed_by_id = owner_u.id
      LEFT JOIN users ops_u ON s.ops_reviewed_by_id = ops_u.id
      LEFT JOIN users pub_u ON s.published_by_id = pub_u.id
      WHERE s.id = ? LIMIT 1`,
      [id]
    );

    if (rows.length === 0) {
      throw new NotFoundError(`Submission #${id} not found.`);
    }

    const submission = rows[0];

    if (user) await assertSubmissionScope(user, submission.property_id);

    const comments = await pool.query(
      `SELECT c.*, u.name as author_name, u.role as author_role
       FROM property_review_comments c
       JOIN users u ON c.author_id = u.id
       WHERE c.submission_id = ?
       ORDER BY c.id ASC`,
      [id]
    );

    const entityType = submission.entity_type === 'APARTMENT' && submission.apartment_id ? 'APARTMENT' : 'PROPERTY';
    const entityId = entityType === 'APARTMENT' ? submission.apartment_id : submission.property_id;

    const media = await pool.query(
      'SELECT id, entity_type, entity_id, file_url, mime_type, caption, is_primary, display_order, is_published FROM media_assets WHERE (submission_id = ? OR (entity_type = ? AND entity_id = ?)) ORDER BY is_primary DESC, display_order ASC, id ASC',
      [id, entityType, entityId]
    );

    return {
      ...submission,
      content_snapshot: typeof submission.content_snapshot === 'string'
        ? (() => { try { return JSON.parse(submission.content_snapshot || '{}'); } catch { return {}; } })()
        : (submission.content_snapshot || {}),
      review_comments: comments,
      media_assets: media,
    };
  }

  /**
   * Two-Stage Independent Review:
   * Stage 1: OWNER
   * Stage 2: OPERATIONS_MANAGER
   */
  static async reviewSubmission(id, {
    action, // 'APPROVED' | 'CHANGES_REQUESTED' | 'REJECTED'
    decisionNotes = '',
    commentTargetType = null,
    commentTargetId = null,
    commentType = 'CORRECTION_REQUIRED',
    commentContent = '',
  }, user, req = null) {
    if (!['APPROVED', 'CHANGES_REQUESTED', 'REJECTED'].includes(action)) {
      throw new ValidationError(`Invalid review action: ${action}. Must be APPROVED, CHANGES_REQUESTED, or REJECTED.`);
    }

    const userRole = String(user.role || '').toUpperCase();
    if (!['OWNER', 'OPERATIONS_MANAGER', 'ADMIN'].includes(userRole)) {
      throw new ForbiddenError('Only an authorized property reviewer may review submissions.');
    }

    if (['CHANGES_REQUESTED', 'REJECTED'].includes(action) && !String(decisionNotes || commentContent || '').trim()) {
      throw new ValidationError('A reason or comment is required when rejecting or requesting changes.');
    }

    const txResult = await pool.withTransaction(async (conn) => {
      const [lockedRows] = await conn.query(
        'SELECT * FROM property_submissions WHERE id = ? FOR UPDATE',
        [id]
      );
      if (lockedRows.length === 0) {
        throw new NotFoundError(`Submission #${id} not found.`);
      }

      const submission = {
        ...lockedRows[0],
        content_snapshot: typeof lockedRows[0].content_snapshot === 'string'
          ? (() => { try { return JSON.parse(lockedRows[0].content_snapshot || '{}'); } catch { return {}; } })()
          : (lockedRows[0].content_snapshot || {}),
      };

      await assertSubmissionScope(user, submission.property_id);

      if (
        ['MANAGER', 'ADMIN'].includes(userRole) &&
        submission.submission_type !== 'NEW_PROPERTY' &&
        user.propertyId &&
        parseInt(user.propertyId, 10) !== parseInt(submission.property_id, 10)
      ) {
        throw new ForbiddenError('You are not authorized to review submissions for another property.');
      }

      if (['REJECTED', 'PUBLISHED', 'CHANGES_REQUESTED'].includes(submission.status)) {
        throw new ConflictError(`Submission cannot be reviewed in its current state (${submission.status}).`);
      }
      if (submission.status === 'APPROVED' && action === 'REJECTED') {
        throw new ConflictError('Cannot reject a submission that has already received full approval.');
      }

      // Segregation of duties: submitter cannot approve their own submission
      if (parseInt(submission.submitted_by_id, 10) === parseInt(user.id, 10)) {
        throw new ForbiddenError('Self-approval violation: Submitters cannot review or approve their own submission.');
      }

      const isOwner = userRole === 'OWNER';
      const isOps = userRole === 'OPERATIONS_MANAGER';
      const isAdmin = userRole === 'ADMIN';
      const adminStage = await this.getAdminStageState(conn);
      const opsStage = await this.getOperationsStageState(conn);

      if (isAdmin && !adminStage.required) {
        throw new ConflictError('No eligible active Administrator approval stage is currently required.');
      }
      if (isOps && !opsStage.required) {
        throw new ConflictError('No eligible initiated Operations Manager approval stage is currently required.');
      }

      if (isOwner && submission.owner_review_status !== 'PENDING') {
        throw new ConflictError('Owner review is no longer pending for this submission.');
      }
      if (isOps && submission.owner_review_status !== 'APPROVED') {
        throw new ConflictError('Owner approval must be recorded before Operations Manager review.');
      }
      if (isAdmin && submission.owner_review_status !== 'APPROVED') {
        throw new ConflictError('Owner approval must be recorded before Administrator review.');
      }
      if (isOps && adminStage.required && submission.admin_review_status !== 'APPROVED') {
        throw new ConflictError('Administrator approval must be recorded before Operations Manager review.');
      }

      if (isOwner) {
        if (submission.owner_review_status === 'APPROVED') {
          throw new ConflictError('Owner approval has already been recorded for this submission.');
        }
      }

      if (isOps) {
        if (submission.ops_review_status === 'APPROVED') {
          throw new ConflictError('Operations Manager approval has already been recorded for this submission.');
        }
      }

      const updates = [];
      const params = [];

      if (isAdmin) {
        updates.push('admin_review_status = ?', 'admin_reviewed_by_id = ?', 'admin_decision_notes = ?', 'admin_reviewed_at = NOW()');
        params.push(action, user.id, decisionNotes || null);
      } else if (isOwner) {
        updates.push('owner_review_status = ?', 'owner_reviewed_by_id = ?', 'owner_decision_notes = ?', 'owner_reviewed_at = NOW()');
        params.push(action, user.id, decisionNotes || null);
      } else if (isOps) {
        updates.push('ops_review_status = ?', 'ops_reviewed_by_id = ?', 'ops_decision_notes = ?', 'ops_reviewed_at = NOW()');
        params.push(action, user.id, decisionNotes || null);
      }

      const newOwnerStatus = isOwner ? action : (submission.owner_review_status || 'PENDING');
      const newOpsStatus = isOps
        ? action
        : (opsStage.required ? (submission.ops_review_status || 'PENDING') : 'SKIPPED');
      const newAdminStatus = isAdmin
        ? action
        : (adminStage.required ? (submission.admin_review_status || 'PENDING') : 'SKIPPED');

      let finalStatus = submission.status;
      if (action === 'REJECTED') {
        finalStatus = 'REJECTED';
      } else if (action === 'CHANGES_REQUESTED') {
        finalStatus = 'CHANGES_REQUESTED';
      } else if (newOwnerStatus === 'APPROVED' && newOpsStatus === 'APPROVED' && ['APPROVED', 'SKIPPED'].includes(newAdminStatus)) {
        finalStatus = 'APPROVED';
      } else if (newOwnerStatus === 'APPROVED') {
        finalStatus = newAdminStatus === 'PENDING' ? 'PENDING_ADMIN_APPROVAL' : 'PENDING_OPS_APPROVAL';
      } else {
        finalStatus = 'PENDING_OWNER_APPROVAL';
      }

      if (!adminStage.required && submission.admin_review_status !== 'SKIPPED') {
        updates.push('admin_review_status = ?');
        params.push('SKIPPED');
      }
      if (!opsStage.required && submission.ops_review_status !== 'SKIPPED') {
        updates.push('ops_review_status = ?');
        params.push('SKIPPED');
      }
      updates.push('status = ?', 'updated_at = NOW()');
      params.push(finalStatus, id);

      await conn.query(`UPDATE property_submissions SET ${updates.join(', ')} WHERE id = ?`, params);

      // Apply approval status to target property or apartment (without auto-publishing!)
      const snap = submission.content_snapshot || {};
      if (submission.entity_type === 'APARTMENT' && submission.apartment_id) {
        if (finalStatus === 'APPROVED') {
          const approvedRate = snap.entered_rate_per_night ?? snap.rate_per_night;
          await conn.query(
            `UPDATE apartments SET
              unit_name = COALESCE(?, unit_name),
              unit_type = COALESCE(?, unit_type),
              description = COALESCE(?, description),
              bedroom_count = COALESCE(?, bedroom_count),
              bathroom_count = COALESCE(?, bathroom_count),
              capacity = COALESCE(?, capacity),
              rate_per_night = COALESCE(?, rate_per_night),
              approved_rate_per_night = COALESCE(?, approved_rate_per_night),
              entered_rate_per_night = COALESCE(?, entered_rate_per_night),
              pricing_status = 'APPROVED',
              approval_status = 'APPROVED',
              approved_snapshot = ?
             WHERE id = ?`,
            [
              snap.unit_name || null,
              snap.unit_type || null,
              snap.description || null,
              snap.bedroom_count || null,
              snap.bathroom_count || null,
              snap.capacity || null,
              approvedRate ?? null,
              approvedRate ?? null,
              approvedRate ?? null,
              JSON.stringify(snap),
              submission.apartment_id,
            ]
          );
        } else {
          await conn.query('UPDATE apartments SET approval_status = ? WHERE id = ?', [finalStatus, submission.apartment_id]);
        }
      } else {
        if (finalStatus === 'APPROVED') {
          await conn.query(
            `UPDATE properties SET
              name = COALESCE(?, name),
              address = COALESCE(?, address),
              location = COALESCE(?, location),
              district = COALESCE(?, district),
              city = COALESCE(?, city),
              state = COALESCE(?, state),
              country = COALESCE(?, country),
              description = COALESCE(?, description),
              environment_description = COALESCE(?, environment_description),
              approval_status = 'APPROVED',
              approved_snapshot = ?
             WHERE id = ?`,
            [
              snap.name || null,
              snap.address || null,
              snap.location || null,
              snap.district || null,
              snap.city || null,
              snap.state || null,
              snap.country || null,
              snap.description || null,
              snap.environment_description || null,
              JSON.stringify(snap),
              submission.property_id,
            ]
          );
          await conn.query(
            `UPDATE event_spaces SET approval_status = 'APPROVED'
             WHERE property_id = ?`,
            [submission.property_id]
          );
        } else {
          await conn.query('UPDATE properties SET approval_status = ? WHERE id = ?', [finalStatus, submission.property_id]);
          await conn.query('UPDATE event_spaces SET approval_status = ? WHERE property_id = ?', [finalStatus, submission.property_id]);
        }
      }

      const noteText = commentContent || decisionNotes;
      if (noteText && noteText.trim()) {
        await conn.query(
          `INSERT INTO property_review_comments (
            submission_id, property_id, author_id, author_role, target_type, target_id, comment_type, content
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            submission.property_id,
            user.id,
            userRole,
            commentTargetType || submission.entity_type || 'PROPERTY',
            commentTargetId || submission.apartment_id || submission.property_id,
            commentType || (action === 'APPROVED' ? 'APPROVAL_NOTE' : 'CORRECTION_REQUIRED'),
            noteText.trim(),
          ]
        );
      }

      const eventEntity = submission.entity_type === 'APARTMENT' ? 'APARTMENT' : 'PROPERTY';
      const eventSuffix = action === 'REJECTED'
        ? 'REJECTED'
        : action === 'CHANGES_REQUESTED'
          ? 'CHANGES_REQUESTED'
          : isOwner ? 'APPROVED_BY_OWNER' : isAdmin ? 'APPROVED_BY_ADMIN' : 'APPROVED_BY_OPERATIONS_MANAGER';
      await BusinessEventsService.enqueue(conn, {
        eventKey: `${eventEntity}_${eventSuffix}:${id}`,
        eventType: `${eventEntity}_${eventSuffix}`,
        ownerModule: eventEntity === 'APARTMENT' ? 'apartments' : 'properties',
        entityType: 'property_submission',
        entityId: id,
        propertyId: submission.property_id,
        actorUserId: user.id,
        payload: { submissionId: Number(id), decisionNotes: decisionNotes || commentContent || null },
      });

      return { submission, finalStatus, newOwnerStatus, newOpsStatus, newAdminStatus };
    });

    const { submission, finalStatus, newOwnerStatus, newOpsStatus, newAdminStatus } = txResult;

    const isStageComplete = action === 'APPROVED';
    await auditService.log({
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: `SUBMISSION_${action}`,
      entityType: 'property_submission',
      entityId: String(id),
      newValues: {
        reviewerRole: userRole,
        action,
        finalStatus,
        ownerReviewStatus: newOwnerStatus,
        adminReviewStatus: newAdminStatus,
        opsReviewStatus: newOpsStatus,
        decisionNotes,
      },
      requestId: req?.id,
      ipAddress: req?.ip,
    });

    await BusinessEventsService.processPending({ limit: 20 });

    return this.getSubmissionById(id, user);
  }

  /**
   * Separate Authorized Publication Action (only after BOTH Owner & Operations Manager approved)
   */
  static async publishSubmission(id, user, req = null) {
    const userRole = String(user.role || '').toUpperCase();
    if (userRole !== 'MANAGER') {
      throw new ForbiddenError('You are not authorized to publish submissions.');
    }

    const submission = await pool.withTransaction(async (conn) => {
      const [lockedRows] = await conn.query(
        'SELECT * FROM property_submissions WHERE id = ? FOR UPDATE',
        [id]
      );
      if (lockedRows.length === 0) {
        throw new NotFoundError(`Submission #${id} not found.`);
      }
      const sub = lockedRows[0];

      await assertSubmissionScope(user, sub.property_id);

      if (
        userRole === 'MANAGER' &&
        sub.submission_type !== 'NEW_PROPERTY' &&
        user.propertyId &&
        parseInt(user.propertyId, 10) !== parseInt(sub.property_id, 10)
      ) {
        throw new ForbiddenError('You are not authorized to publish submissions for another property.');
      }

      if (sub.status === 'PUBLISHED') {
        throw new ConflictError('Submission has already been published.');
      }

      const adminStage = await this.getAdminStageState(conn);
      const opsStage = await this.getOperationsStageState(conn);
      const adminStatus = adminStage.required ? sub.admin_review_status : 'SKIPPED';
      const opsStatus = opsStage.required ? sub.ops_review_status : 'SKIPPED';
      if (sub.owner_review_status !== 'APPROVED' || !['APPROVED', 'SKIPPED'].includes(opsStatus) || !['APPROVED', 'SKIPPED'].includes(adminStatus)) {
        throw new ConflictError(
          `Publication blocked: Owner (${sub.owner_review_status}), Administrator (${adminStatus}) and Operations Manager (${opsStatus}) approvals are required.`
        );
      }

      if (sub.status !== 'APPROVED') {
        throw new ConflictError(`Submission must be in APPROVED state before publishing (current: ${sub.status}).`);
      }

      if (sub.entity_type === 'APARTMENT' && sub.apartment_id) {
        const [propRows] = await conn.query(
          'SELECT id, name, status, approval_status, is_archived FROM properties WHERE id = ? FOR UPDATE',
          [sub.property_id]
        );
        const parentProp = propRows[0];
        if (!parentProp) {
          throw new NotFoundError(`Parent property #${sub.property_id} not found.`);
        }
        if (parentProp.is_archived || parentProp.status === 'ARCHIVED') {
          throw new ConflictError(`Cannot publish apartment: parent property "${parentProp.name}" is ARCHIVED.`);
        }
        if (parentProp.status !== 'ACTIVE' || parentProp.approval_status !== 'PUBLISHED') {
          throw new ConflictError(
            `Cannot publish apartment: parent property "${parentProp.name}" must be explicitly published first.`
          );
        }

        const [aptRows] = await conn.query(
          'SELECT id, rate_per_night, entered_rate_per_night, approved_rate_per_night FROM apartments WHERE id = ? FOR UPDATE',
          [sub.apartment_id]
        );
        if (!aptRows || aptRows.length === 0) {
          throw new NotFoundError(
            `Target apartment #${sub.apartment_id} no longer exists in apartments table and cannot be published.`
          );
        }
        const snap = typeof sub.content_snapshot === 'string'
          ? (() => { try { return JSON.parse(sub.content_snapshot); } catch { return {}; } })()
          : (sub.content_snapshot || {});
        const fallbackRate = aptRows[0].approved_rate_per_night ?? aptRows[0].entered_rate_per_night ?? aptRows[0].rate_per_night ?? snap.entered_rate_per_night ?? snap.rate_per_night;

        await conn.query(
          `UPDATE apartments
           SET is_active = 1,
               approval_status = 'PUBLISHED',
               pricing_status = 'APPROVED',
               approved_rate_per_night = COALESCE(approved_rate_per_night, ?),
               published_at = NOW(),
               published_by_id = ?
           WHERE id = ?`,
          [fallbackRate ?? null, user.id, sub.apartment_id]
        );
        await conn.query(
          `UPDATE media_assets SET is_published = 1 WHERE (submission_id = ? OR (entity_type = 'APARTMENT' AND entity_id = ?))`,
          [id, sub.apartment_id]
        );
      } else {
        if (sub.submission_type === 'NEW_PROPERTY') {
          await this.assertPropertyOnboardingComplete(conn, sub.property_id);
        }
        await conn.query(
          `UPDATE properties
           SET status = 'ACTIVE',
               is_archived = FALSE,
               approval_status = 'PUBLISHED',
               published_at = NOW(),
               published_by_id = ?
           WHERE id = ?`,
          [user.id, sub.property_id]
        );
        await conn.query(
          `UPDATE media_assets SET is_published = 1 WHERE (submission_id = ? OR (entity_type = 'PROPERTY' AND entity_id = ?))`,
          [id, sub.property_id]
        );
        await conn.query(
          `UPDATE event_spaces SET status = 'ACTIVE', approval_status = 'PUBLISHED' WHERE property_id = ?`,
          [sub.property_id]
        );
        await conn.query(
          `UPDATE media_assets SET is_published = 1
           WHERE submission_id = ? OR (entity_type = 'EVENT_SPACE' AND event_space_id IN (
             SELECT id FROM event_spaces WHERE property_id = ?
           ))`,
          [id, sub.property_id]
        );
      }

      await conn.query(
        `UPDATE property_submissions SET status = 'PUBLISHED', published_at = NOW(), published_by_id = ?, updated_at = NOW() WHERE id = ?`,
        [user.id, id]
      );

      const eventEntity = sub.entity_type === 'APARTMENT' ? 'APARTMENT' : 'PROPERTY';
      await BusinessEventsService.enqueue(conn, {
        eventKey: `${eventEntity}_PUBLISHED:${id}`,
        eventType: `${eventEntity}_PUBLISHED`,
        ownerModule: eventEntity === 'APARTMENT' ? 'apartments' : 'properties',
        entityType: 'property_submission',
        entityId: id,
        propertyId: sub.property_id,
        actorUserId: user.id,
        payload: { submissionId: Number(id) },
      });

      return sub;
    });

    await auditService.log({
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'PROPERTY_SUBMISSION_PUBLISHED',
      entityType: 'property_submission',
      entityId: String(id),
      newValues: {
        status: 'PUBLISHED',
        entityType: submission.entity_type,
        propertyId: submission.property_id,
        apartmentId: submission.apartment_id,
      },
      requestId: req?.id,
      ipAddress: req?.ip,
    });

    await BusinessEventsService.processPending({ limit: 20 });

    try {
      const metaRows = await pool.query(
        'SELECT p.name AS property_name, a.unit_name AS apartment_name FROM property_submissions ps JOIN properties p ON ps.property_id = p.id LEFT JOIN apartments a ON ps.apartment_id = a.id WHERE ps.id = ? LIMIT 1',
        [id]
      );
      const meta = metaRows[0] || {};
      await ChatService.notifyManagementGroupOnSubmission({
        submission: { ...submission, status: 'PUBLISHED' },
        propertyName: meta.property_name || `Property #${submission.property_id}`,
        apartmentName: meta.apartment_name || null,
        submittedByUser: user,
        eventType: 'PUBLISHED',
      });
    } catch (_) {}

    return this.getSubmissionById(id, user);
  }
}

module.exports = PropertySubmissionsService;
