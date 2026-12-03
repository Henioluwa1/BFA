const crypto = require('crypto');
const PDFDocument = require('pdfkit');
const pool = require('../../db/pool');
const AuditService = require('../../core/audit/audit.service');
const PrivateStorageService = require('../maintenance/privateStorage.service');
const {
  ValidationError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
} = require('../../core/errors/apiError');

const CRM_FULL_ROLES = ['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER', 'RECEPTIONIST'];
const CRM_MANAGE_ROLES = ['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];
const CRM_SUMMARY_ROLES = ['SUPER_ADMIN', 'ADMIN', 'OWNER', 'MANAGER', 'OPERATIONS_MANAGER', 'RECEPTIONIST'];

function rowsOf(res) {
  if (!res) return [];
  if (Array.isArray(res)) {
    if (Array.isArray(res[0])) return res[0];
    return res;
  }
  if (Array.isArray(res.rows)) return res.rows;
  return [];
}

function makeCode(prefix) {
  const ym = new Date().toISOString().slice(0, 7).replace('-', '');
  const rnd = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${ym}-${rnd}`;
}

class CrmService {
  static getRole(user) {
    return String(user?.role || '').toUpperCase();
  }

  static enforceRoles(user, allowed, label = 'perform this CRM action') {
    const role = this.getRole(user);
    if (!allowed.includes(role)) {
      throw new ForbiddenError(`Access denied: Role '${role}' is not authorized to ${label}.`);
    }
    return role;
  }

  static resolvePropertyScope(user, requestedPropertyId) {
    const role = this.getRole(user);
    if (['SUPER_ADMIN', 'ADMIN', 'OWNER'].includes(role)) {
      if (requestedPropertyId && requestedPropertyId !== 'all') {
        const pid = parseInt(requestedPropertyId, 10);
        if (!Number.isInteger(pid) || pid < 1) throw new ValidationError('Invalid propertyId.');
        return pid;
      }
      return null;
    }
    if (!user?.propertyId) {
      throw new ForbiddenError('Access denied: User is not assigned to any property.');
    }
    const ownId = parseInt(user.propertyId, 10);
    if (requestedPropertyId && requestedPropertyId !== 'all' && parseInt(requestedPropertyId, 10) !== ownId) {
      throw new ForbiddenError('Access denied: You cannot access CRM data outside your assigned property.');
    }
    return ownId;
  }

  // ─── 1. CRM DASHBOARD (Aggregated Metrics; SUPER_ADMIN & OWNER safe) ────
  static async getDashboard(query, user) {
    const role = this.enforceRoles(user, CRM_SUMMARY_ROLES, 'view the CRM dashboard');
    const propId = this.resolvePropertyScope(user, query.propertyId);
    const pFilter = propId ? 'AND property_id = ?' : '';
    const pParams = propId ? [propId] : [];

    const [
      guestCountsRes,
      stayStatsRes,
      inqRes,
      srRes,
      compRes,
      fbRes,
      retRes,
    ] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS total_guests,
                SUM(CASE WHEN created_at >= NOW() - INTERVAL '30 days' THEN 1 ELSE 0 END)::int AS new_guests_30d
         FROM guests WHERE is_merged = FALSE`
      ),
      pool.query(
        `SELECT SUM(CASE WHEN status = 'CONFIRMED' AND check_in_date BETWEEN CURRENT_DATE AND CURRENT_DATE + INTERVAL '7 days' THEN 1 ELSE 0 END)::int AS upcoming_arrivals,
                SUM(CASE WHEN status = 'CHECKED_IN' THEN 1 ELSE 0 END)::int AS currently_staying,
                SUM(CASE WHEN status = 'COMPLETED' AND check_out_date BETWEEN CURRENT_DATE - INTERVAL '7 days' AND CURRENT_DATE THEN 1 ELSE 0 END)::int AS recent_departures,
                SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END)::int AS completed_stays
         FROM reservations WHERE 1=1 ${pFilter}`,
        pParams
      ),
      pool.query(
        `SELECT SUM(CASE WHEN status IN ('OPEN', 'IN_PROGRESS', 'PENDING', 'ESCALATED') THEN 1 ELSE 0 END)::int AS open_conversations,
                SUM(CASE WHEN status = 'OPEN' THEN 1 ELSE 0 END)::int AS open_enquiries,
                ROUND(AVG(EXTRACT(EPOCH FROM (first_response_at - submitted_at)) / 60.0) FILTER (WHERE first_response_at IS NOT NULL), 1) AS avg_response_mins,
                ROUND(AVG(EXTRACT(EPOCH FROM (resolved_at - submitted_at)) / 3600.0) FILTER (WHERE resolved_at IS NOT NULL), 1) AS avg_resolution_hours
         FROM contact_inquiries WHERE 1=1 ${pFilter}`,
        pParams
      ),
      pool.query(
        `SELECT SUM(CASE WHEN status IN ('OPEN', 'ASSIGNED', 'IN_PROGRESS', 'PENDING_GUEST') THEN 1 ELSE 0 END)::int AS pending_service_requests,
                COUNT(*)::int AS total_service_requests
         FROM guest_service_requests WHERE 1=1 ${pFilter}`,
        pParams
      ),
      pool.query(
        `SELECT SUM(CASE WHEN status IN ('OPEN', 'INVESTIGATING', 'ESCALATED', 'REOPENED') THEN 1 ELSE 0 END)::int AS unresolved_complaints,
                COUNT(*)::int AS total_complaints,
                ROUND(AVG(EXTRACT(EPOCH FROM (resolved_at - created_at)) / 3600.0) FILTER (WHERE resolved_at IS NOT NULL), 1) AS avg_complaint_resolution_hours
         FROM guest_complaints WHERE 1=1 ${pFilter}`,
        pParams
      ),
      pool.query(
        `SELECT COUNT(*)::int AS feedback_count,
                ROUND(AVG(overall_rating)::numeric, 2) AS avg_satisfaction_rating
         FROM guest_feedback WHERE 1=1 ${pFilter}`,
        pParams
      ),
      pool.query(
        `SELECT COUNT(*) FILTER (WHERE stay_cnt >= 2)::int AS repeat_guests,
                COUNT(*) FILTER (WHERE stay_cnt = 1)::int AS single_stay_guests
         FROM (
           SELECT g.id, COUNT(r.id) AS stay_cnt
           FROM guests g
           JOIN reservations r ON (r.guest_id = g.id OR LOWER(r.tenant_email) = LOWER(g.email))
           WHERE g.is_merged = FALSE AND r.status != 'CANCELLED' ${propId ? 'AND r.property_id = ?' : ''}
           GROUP BY g.id
         ) sub`,
        pParams
      ),
    ]);

    const gc = rowsOf(guestCountsRes)[0] || {};
    const ss = rowsOf(stayStatsRes)[0] || {};
    const inq = rowsOf(inqRes)[0] || {};
    const sr = rowsOf(srRes)[0] || {};
    const cmp = rowsOf(compRes)[0] || {};
    const fb = rowsOf(fbRes)[0] || {};
    const ret = rowsOf(retRes)[0] || {};

    const completedStays = Number(ss.completed_stays || 0);
    const fbCount = Number(fb.feedback_count || 0);

    return {
      roleScope: role,
      propertyScopeId: propId,
      metrics: {
        totalGuests: Number(gc.total_guests || 0),
        newGuests30d: Number(gc.new_guests_30d || 0),
        repeatGuests: Number(ret.repeat_guests || 0),
        upcomingArrivals: Number(ss.upcoming_arrivals || 0),
        currentlyStaying: Number(ss.currently_staying || 0),
        recentDepartures: Number(ss.recent_departures || 0),
        openEnquiries: Number(inq.open_enquiries || 0),
        openConversations: Number(inq.open_conversations || 0),
        pendingServiceRequests: Number(sr.pending_service_requests || 0),
        unresolvedComplaints: Number(cmp.unresolved_complaints || 0),
        avgResponseMinutes: inq.avg_response_mins !== null && inq.avg_response_mins !== undefined ? Number(inq.avg_response_mins) : null,
        avgResolutionHours: inq.avg_resolution_hours !== null && inq.avg_resolution_hours !== undefined ? Number(inq.avg_resolution_hours) : null,
        avgComplaintResolutionHours: cmp.avg_complaint_resolution_hours !== null && cmp.avg_complaint_resolution_hours !== undefined ? Number(cmp.avg_complaint_resolution_hours) : null,
        avgSatisfactionRating: fb.avg_satisfaction_rating !== null && fb.avg_satisfaction_rating !== undefined ? Number(fb.avg_satisfaction_rating) : null,
        feedbackCount: fbCount,
        feedbackCompletionPct: completedStays > 0 ? Number(((fbCount / completedStays) * 100).toFixed(1)) : null,
        repeatGuestRatePct:
          Number(ret.repeat_guests || 0) + Number(ret.single_stay_guests || 0) > 0
            ? Number(((Number(ret.repeat_guests || 0) / (Number(ret.repeat_guests || 0) + Number(ret.single_stay_guests || 0))) * 100).toFixed(1))
            : null,
      },
    };
  }

  // ─── 2. CENTRAL GUEST DIRECTORY, PROFILE, DUPLICATE DETECTION & MERGE ───
  static async listGuests(query, user) {
    this.enforceRoles(user, CRM_FULL_ROLES, 'view guest directory');
    const propId = this.resolvePropertyScope(user, query.propertyId);
    const search = (query.search || '').trim();
    const segment = (query.segment || '').toUpperCase();
    const limit = Math.min(100, Math.max(1, parseInt(query.pageSize, 10) || 25));
    const page = Math.max(1, parseInt(query.page, 10) || 1);
    const offset = (page - 1) * limit;

    const where = ['g.is_merged = FALSE'];
    const params = [];

    if (propId) {
      where.push(`EXISTS (SELECT 1 FROM reservations rp WHERE (rp.guest_id = g.id OR LOWER(rp.tenant_email) = LOWER(g.email)) AND rp.property_id = ?)`);
      params.push(propId);
    }

    if (search) {
      where.push(`(
        g.display_name ILIKE ? OR g.email ILIKE ? OR g.phone ILIKE ?
        OR g.guest_reference ILIKE ?
        OR EXISTS (SELECT 1 FROM reservations rs WHERE (rs.guest_id = g.id OR LOWER(rs.tenant_email) = LOWER(g.email)) AND rs.reservation_code ILIKE ?)
      )`);
      const t = `%${search}%`;
      params.push(t, t, t, t, t);
    }

    const sql = `
      SELECT g.id, g.guest_reference, g.first_name, g.last_name, g.display_name,
             g.email, g.phone, g.city, g.country, g.status, g.vip_tier,
             g.special_requests, g.created_at,
             COUNT(DISTINCT r.id)::int AS total_reservations,
             COUNT(DISTINCT r.id) FILTER (WHERE r.status = 'COMPLETED')::int AS completed_stays,
             MAX(r.check_out_date) AS last_stay_date,
             MIN(r.check_in_date) FILTER (WHERE r.status IN ('CONFIRMED', 'CHECKED_IN') AND r.check_in_date >= CURRENT_DATE) AS next_reservation_date
      FROM guests g
      LEFT JOIN reservations r ON (r.guest_id = g.id OR LOWER(r.tenant_email) = LOWER(g.email)) AND r.status != 'CANCELLED'
      WHERE ${where.join(' AND ')}
      GROUP BY g.id
      ${segment === 'REPEAT' ? 'HAVING COUNT(DISTINCT r.id) FILTER (WHERE r.status = \'COMPLETED\') >= 2' : ''}
      ${segment === 'NEW' ? 'HAVING COUNT(DISTINCT r.id) FILTER (WHERE r.status = \'COMPLETED\') < 2' : ''}
      ORDER BY g.created_at DESC
      LIMIT ? OFFSET ?
    `;
    params.push(limit, offset);

    const rows = rowsOf(await pool.query(sql, params));
    return { page, pageSize: limit, guests: rows };
  }

  static async getGuestProfile(guestId, user) {
    const role = this.enforceRoles(user, CRM_FULL_ROLES, 'view full guest CRM profile');
    const propId = this.resolvePropertyScope(user, null);

    const guestRows = rowsOf(await pool.query('SELECT * FROM guests WHERE id = ? AND is_merged = FALSE', [guestId]));
    if (!guestRows.length) throw new NotFoundError(`Guest #${guestId} not found.`);
    const guest = { ...guestRows[0] };

    // Property isolation check for property-scoped roles
    if (propId) {
      const scopeCheck = rowsOf(
        await pool.query(
          `SELECT 1 FROM reservations WHERE (guest_id = ? OR LOWER(tenant_email) = LOWER(?)) AND property_id = ? LIMIT 1`,
          [guestId, guest.email, propId]
        )
      );
      if (!scopeCheck.length) {
        throw new ForbiddenError('Access denied: Guest does not belong to your assigned property.');
      }
    }

    // Restrict sensitive internal notes for RECEPTIONIST / OPERATIONS_MANAGER
    const canViewInternalNotes = ['ADMIN', 'MANAGER'].includes(role);
    if (!canViewInternalNotes) {
      delete guest.internal_notes;
    }

    const [resRows, extRows, inqRows, srRows, fbRows, cmpRows, loyRows] = await Promise.all([
      pool.query(
        `SELECT r.id, r.reservation_code, r.property_id, p.name AS property_name, a.unit_number,
                r.check_in_date, r.check_out_date, r.status, r.source, r.created_at
         FROM reservations r
         JOIN properties p ON p.id = r.property_id
         JOIN apartments a ON a.id = r.apartment_id
         WHERE (r.guest_id = ? OR LOWER(r.tenant_email) = LOWER(?)) ${propId ? 'AND r.property_id = ?' : ''}
         ORDER BY r.check_in_date DESC`,
        propId ? [guestId, guest.email, propId] : [guestId, guest.email]
      ),
      pool.query(
        `SELECT id, extension_reference, reservation_id, original_reservation_code, requested_check_out_date, status, created_at
         FROM stay_extensions
         WHERE (guest_id = ? OR LOWER(guest_email) = LOWER(?)) ${propId ? 'AND property_id = ?' : ''}
         ORDER BY created_at DESC`,
        propId ? [guestId, guest.email, propId] : [guestId, guest.email]
      ),
      pool.query(
        `SELECT id, inquiry_reference, inquiry_department, inquiry_category, inquiry_subject, status, priority,
                current_assignee_id, submitted_at, first_response_at, resolved_at
         FROM contact_inquiries
         WHERE (matched_guest_id = ? OR LOWER(client_email) = LOWER(?)) ${propId ? 'AND property_id = ?' : ''}
         ORDER BY submitted_at DESC`,
        propId ? [guestId, guest.email, propId] : [guestId, guest.email]
      ),
      pool.query(
        `SELECT sr.*, p.name AS property_name, a.unit_number, u.name AS assigned_to_name
         FROM guest_service_requests sr
         JOIN properties p ON p.id = sr.property_id
         LEFT JOIN apartments a ON a.id = sr.apartment_id
         LEFT JOIN users u ON u.id = sr.assigned_to_id
         WHERE sr.guest_id = ? ${propId ? 'AND sr.property_id = ?' : ''}
         ORDER BY sr.created_at DESC`,
        propId ? [guestId, propId] : [guestId]
      ),
      pool.query(
        `SELECT gf.*, p.name AS property_name
         FROM guest_feedback gf
         JOIN properties p ON p.id = gf.property_id
         WHERE gf.guest_id = ? ${propId ? 'AND gf.property_id = ?' : ''}
         ORDER BY gf.submitted_at DESC`,
        propId ? [guestId, propId] : [guestId]
      ),
      pool.query(
        `SELECT gc.id, gc.complaint_code, gc.category, gc.subject, gc.description, gc.severity, gc.priority,
                gc.status, gc.guest_facing_response, gc.resolution_notes, gc.created_at, gc.resolved_at,
                ${canViewInternalNotes ? 'gc.internal_notes,' : ''} p.name AS property_name
         FROM guest_complaints gc
         JOIN properties p ON p.id = gc.property_id
         WHERE gc.guest_id = ? ${propId ? 'AND gc.property_id = ?' : ''}
         ORDER BY gc.created_at DESC`,
        propId ? [guestId, propId] : [guestId]
      ),
      this.syncAndGetGuestLoyalty(guestId, guest.email),
    ]);

    const reservations = rowsOf(resRows);
    const completedStays = reservations.filter((r) => r.status === 'COMPLETED').length;

    return {
      profile: {
        ...guest,
        isRepeatGuest: completedStays >= 2,
        completedStays,
      },
      loyalty: loyRows,
      reservations,
      extensions: rowsOf(extRows),
      communications: rowsOf(inqRows),
      serviceRequests: rowsOf(srRows),
      feedback: rowsOf(fbRows),
      complaints: rowsOf(cmpRows),
      canViewInternalNotes,
    };
  }

  static async updateGuestCrmProfile(guestId, data, user, req = null) {
    const role = this.enforceRoles(user, CRM_FULL_ROLES, 'update guest CRM profile');
    const existingRows = rowsOf(await pool.query('SELECT * FROM guests WHERE id = ? AND is_merged = FALSE', [guestId]));
    if (!existingRows.length) throw new NotFoundError(`Guest #${guestId} not found.`);

    const sets = [];
    const params = [];

    if (data.preferences_json !== undefined) {
      sets.push('preferences_json = ?');
      params.push(JSON.stringify(data.preferences_json || {}));
    }
    if (data.special_requests !== undefined) {
      sets.push('special_requests = ?');
      params.push(data.special_requests);
    }
    if (data.internal_notes !== undefined) {
      if (!['ADMIN', 'MANAGER'].includes(role)) {
        throw new ForbiddenError('Only ADMIN or MANAGER may modify sensitive internal guest notes.');
      }
      sets.push('internal_notes = ?');
      params.push(data.internal_notes);
    }
    if (data.id_document_base64) {
      const saved = await PrivateStorageService.saveBase64File({
        base64Data: data.id_document_base64,
        originalName: data.id_document_filename || 'guest-id',
        mimeType: data.id_document_mime || 'image/jpeg',
        subfolder: 'guest_ids',
      });
      sets.push('id_document_path = ?', 'id_document_filename = ?', 'id_document_mime = ?');
      params.push(saved.filePath, saved.filename, saved.mimeType);
    }

    if (sets.length === 0) throw new ValidationError('No valid CRM profile fields provided.');
    sets.push('updated_at = CURRENT_TIMESTAMP');
    params.push(guestId);

    await pool.query(`UPDATE guests SET ${sets.join(', ')} WHERE id = ?`, params);

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'GUEST_CRM_PROFILE_UPDATED',
      entityType: 'guest',
      entityId: guestId,
      newValues: {
        updatedPreferences: data.preferences_json !== undefined,
        updatedSpecialRequests: data.special_requests !== undefined,
        updatedInternalNotes: data.internal_notes !== undefined,
        uploadedIdDoc: Boolean(data.id_document_base64),
      },
    }).catch(() => {});

    return this.getGuestProfile(guestId, user);
  }

  static async findDuplicateCandidates(guestId, user) {
    this.enforceRoles(user, CRM_MANAGE_ROLES, 'inspect duplicate guest candidates');
    const guestRows = rowsOf(await pool.query('SELECT * FROM guests WHERE id = ? AND is_merged = FALSE', [guestId]));
    if (!guestRows.length) throw new NotFoundError(`Guest #${guestId} not found.`);
    const g = guestRows[0];

    // Match reliably by email, phone, or identification_number — NEVER by name alone!
    const candidates = rowsOf(
      await pool.query(
        `SELECT id, guest_reference, display_name, email, phone, identification_number, created_at
         FROM guests
         WHERE id != ? AND is_merged = FALSE
           AND (
             (email IS NOT NULL AND LOWER(email) = LOWER(?))
             OR (phone IS NOT NULL AND phone = ?)
             OR (identification_number IS NOT NULL AND identification_number != '' AND identification_number = ?)
           )`,
        [guestId, g.email || '', g.phone || '', g.identification_number || '']
      )
    );
    return { guestId: Number(guestId), candidates };
  }

  static async mergeGuests({ sourceGuestId, targetGuestId, reason }, user, req = null) {
    const role = this.enforceRoles(user, ['ADMIN', 'MANAGER'], 'merge duplicate guest profiles');
    const srcId = parseInt(sourceGuestId, 10);
    const tgtId = parseInt(targetGuestId, 10);
    if (!srcId || !tgtId || srcId === tgtId) {
      throw new ValidationError('Valid distinct sourceGuestId and targetGuestId are required.');
    }
    if (!reason || String(reason).trim().length < 5) {
      throw new ValidationError('A clear merge reason (at least 5 characters) is required.');
    }

    const [srcRows, tgtRows] = await Promise.all([
      pool.query('SELECT * FROM guests WHERE id = ? AND is_merged = FALSE', [srcId]),
      pool.query('SELECT * FROM guests WHERE id = ? AND is_merged = FALSE', [tgtId]),
    ]);
    const src = rowsOf(srcRows)[0];
    const tgt = rowsOf(tgtRows)[0];
    if (!src || !tgt) throw new NotFoundError('Source or target guest profile not found or already merged.');

    // Never allow merging purely on name if email, phone, and ID all differ
    const sameEmail = src.email && tgt.email && src.email.toLowerCase() === tgt.email.toLowerCase();
    const samePhone = src.phone && tgt.phone && src.phone.replace(/\s+/g, '') === tgt.phone.replace(/\s+/g, '');
    const sameIdNum = src.identification_number && tgt.identification_number && src.identification_number === tgt.identification_number;
    if (!sameEmail && !samePhone && !sameIdNum) {
      throw new ValidationError('Controlled merge rejected: Guests do not share email, phone, or identification number. Never merge on name alone.');
    }

    await Promise.all([
      pool.query('UPDATE reservations SET guest_id = ? WHERE guest_id = ?', [tgtId, srcId]),
      pool.query('UPDATE contact_inquiries SET matched_guest_id = ? WHERE matched_guest_id = ?', [tgtId, srcId]),
      pool.query('UPDATE guest_service_requests SET guest_id = ? WHERE guest_id = ?', [tgtId, srcId]),
      pool.query('UPDATE guest_complaints SET guest_id = ? WHERE guest_id = ?', [tgtId, srcId]),
      pool.query('UPDATE stay_extensions SET guest_id = ? WHERE guest_id = ?', [tgtId, srcId]),
      pool.query('UPDATE guests SET is_merged = TRUE, merged_into_guest_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [tgtId, srcId]),
      pool.query(
        'INSERT INTO guest_merge_logs (source_guest_id, target_guest_id, merged_by_id, merge_reason, snapshot_json) VALUES (?, ?, ?, ?, ?)',
        [srcId, tgtId, user.id, String(reason).trim(), JSON.stringify(src)]
      ),
    ]);

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'GUEST_PROFILE_MERGED',
      entityType: 'guest',
      entityId: tgtId,
      newValues: { sourceGuestId: srcId, targetGuestId: tgtId, reason: String(reason).trim() },
    }).catch(() => {});

    return this.getGuestProfile(tgtId, user);
  }

  // ─── 3. COMPLETE GUEST JOURNEY TIMELINE ──────────────────────────────────
  static async getGuestJourney(guestId, user) {
    const profileBundle = await this.getGuestProfile(guestId, user);
    const events = [];

    for (const inq of profileBundle.communications) {
      events.push({
        stage: 'ENQUIRY_RECEIVED',
        title: `Enquiry #${inq.inquiry_reference} (${inq.inquiry_category || inq.inquiry_department})`,
        timestamp: inq.submitted_at,
        status: inq.status,
        reference: inq.inquiry_reference,
      });
      if (inq.first_response_at) {
        events.push({
          stage: 'COMMUNICATION_RESPONSE',
          title: `Staff Response on #${inq.inquiry_reference}`,
          timestamp: inq.first_response_at,
          status: 'RESPONDED',
          reference: inq.inquiry_reference,
        });
      }
    }

    for (const r of profileBundle.reservations) {
      events.push({
        stage: 'RESERVATION_CREATED',
        title: `Reservation #${r.reservation_code} (${r.property_name} • Unit ${r.unit_number})`,
        timestamp: r.created_at,
        status: r.status,
        property: r.property_name,
        reference: r.reservation_code,
      });
      if (r.status === 'CHECKED_IN' || r.status === 'COMPLETED') {
        events.push({
          stage: 'GUEST_CHECKIN',
          title: `Checked In — Unit ${r.unit_number}`,
          timestamp: `${String(r.check_in_date).slice(0, 10)}T14:00:00Z`,
          status: 'CHECKED_IN',
          property: r.property_name,
          reference: r.reservation_code,
        });
      }
      if (r.status === 'COMPLETED') {
        events.push({
          stage: 'GUEST_CHECKOUT',
          title: `Checked Out — Unit ${r.unit_number}`,
          timestamp: `${String(r.check_out_date).slice(0, 10)}T11:00:00Z`,
          status: 'COMPLETED',
          property: r.property_name,
          reference: r.reservation_code,
        });
      }
    }

    for (const ext of profileBundle.extensions) {
      events.push({
        stage: 'BOOKING_EXTENSION',
        title: `Stay Extension #${ext.extension_reference} for #${ext.original_reservation_code}`,
        timestamp: ext.created_at,
        status: ext.status,
        reference: ext.extension_reference,
      });
    }

    for (const sr of profileBundle.serviceRequests) {
      events.push({
        stage: 'SERVICE_REQUEST',
        title: `Service Request #${sr.request_code} (${sr.category})`,
        timestamp: sr.created_at,
        status: sr.status,
        property: sr.property_name,
        staffName: sr.assigned_to_name || null,
        reference: sr.request_code,
      });
    }

    for (const cmp of profileBundle.complaints) {
      events.push({
        stage: 'COMPLAINT',
        title: `Complaint #${cmp.complaint_code}: ${cmp.subject}`,
        timestamp: cmp.created_at,
        status: cmp.status,
        property: cmp.property_name,
        reference: cmp.complaint_code,
      });
    }

    for (const fb of profileBundle.feedback) {
      events.push({
        stage: 'FEEDBACK_SUBMITTED',
        title: `Post-Stay Feedback #${fb.feedback_code} (${fb.overall_rating}/5 ★)`,
        timestamp: fb.submitted_at,
        status: 'SUBMITTED',
        property: fb.property_name,
        reference: fb.feedback_code,
      });
    }

    events.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    return {
      guestId: Number(guestId),
      guestReference: profileBundle.profile.guest_reference,
      guestName: profileBundle.profile.display_name,
      timeline: events,
    };
  }

  // ─── 4. COMMUNICATION CENTRE (Extends Contact Desk) ─────────────────────
  static async listCommunications(query, user) {
    this.enforceRoles(user, CRM_FULL_ROLES, 'view guest communications');
    const propId = this.resolvePropertyScope(user, query.propertyId);
    const where = ['1=1'];
    const params = [];

    if (propId) {
      where.push('ci.property_id = ?');
      params.push(propId);
    }
    if (query.status && query.status !== 'ALL') {
      where.push('ci.status = ?');
      params.push(String(query.status).toUpperCase());
    }
    if (query.category && query.category !== 'ALL') {
      where.push('ci.inquiry_category = ?');
      params.push(String(query.category).toUpperCase());
    }
    if (query.search) {
      const t = `%${String(query.search).trim()}%`;
      where.push('(ci.inquiry_reference ILIKE ? OR ci.client_name ILIKE ? OR ci.client_email ILIKE ? OR ci.inquiry_subject ILIKE ?)');
      params.push(t, t, t, t);
    }

    const items = rowsOf(
      await pool.query(
        `SELECT ci.id, ci.inquiry_reference, ci.client_name, ci.client_email, ci.client_phone,
                ci.matched_guest_id, ci.matched_reservation_id, ci.booking_reference,
                ci.property_id, p.name AS property_name,
                ci.inquiry_department, ci.inquiry_category, ci.inquiry_subject, ci.inquiry_message,
                ci.status, ci.priority, ci.current_assignee_id, u.name AS assignee_name,
                ci.submitted_at, ci.first_response_at, ci.resolved_at,
                (SELECT COUNT(*)::int FROM inquiry_messages im WHERE im.inquiry_id = ci.id AND im.is_client_response = TRUE AND im.read_by_staff_at IS NULL) AS unread_count
         FROM contact_inquiries ci
         LEFT JOIN properties p ON p.id = ci.property_id
         LEFT JOIN users u ON u.id = ci.current_assignee_id
         WHERE ${where.join(' AND ')}
         ORDER BY ci.submitted_at DESC
         LIMIT 100`,
        params
      )
    );
    return { conversations: items };
  }

  static async getCommunicationThread(inquiryId, user) {
    this.enforceRoles(user, CRM_FULL_ROLES, 'view guest communication thread');
    const propId = this.resolvePropertyScope(user, null);

    const rows = rowsOf(await pool.query('SELECT * FROM contact_inquiries WHERE id = ?', [inquiryId]));
    if (!rows.length) throw new NotFoundError(`Conversation #${inquiryId} not found.`);
    const conv = rows[0];
    if (propId && conv.property_id && Number(conv.property_id) !== propId) {
      throw new ForbiddenError('Access denied: Conversation belongs to another property.');
    }

    const messages = rowsOf(
      await pool.query(
        `SELECT id, inquiry_id, sender_type, sender_user_id, sender_display_name,
                message_body, is_internal, is_client_response, read_by_staff_at, created_at
         FROM inquiry_messages WHERE inquiry_id = ? ORDER BY created_at ASC`,
        [inquiryId]
      )
    );

    return { conversation: conv, messages };
  }

  // ─── 5. GUEST SERVICE REQUESTS (Integrates Stage 2.5 & Stage 2.6) ────────
  static async listServiceRequests(query, user) {
    const role = this.enforceRoles(user, [...CRM_FULL_ROLES, 'STAFF'], 'view guest service requests');
    const propId = this.resolvePropertyScope(user, query.propertyId);

    const where = ['1=1'];
    const params = [];

    if (role === 'STAFF') {
      where.push('sr.assigned_to_id = ?');
      params.push(user.id);
    } else if (propId) {
      where.push('sr.property_id = ?');
      params.push(propId);
    }

    if (query.status && query.status !== 'ALL') {
      where.push('sr.status = ?');
      params.push(String(query.status).toUpperCase());
    }

    const requests = rowsOf(
      await pool.query(
        `SELECT sr.id, sr.request_code, sr.guest_id, g.display_name AS guest_name, g.guest_reference,
                sr.reservation_id, r.reservation_code, sr.property_id, p.name AS property_name,
                sr.apartment_id, a.unit_number, sr.category, sr.description, sr.priority, sr.status,
                sr.assigned_to_id, u.name AS assigned_to_name, sr.assigned_department,
                sr.linked_housekeeping_task_id, sr.linked_maintenance_request_id,
                sr.resolution_notes, sr.guest_confirmed, sr.created_at, sr.resolved_at
         FROM guest_service_requests sr
         JOIN guests g ON g.id = sr.guest_id
         LEFT JOIN reservations r ON r.id = sr.reservation_id
         JOIN properties p ON p.id = sr.property_id
         LEFT JOIN apartments a ON a.id = sr.apartment_id
         LEFT JOIN users u ON u.id = sr.assigned_to_id
         WHERE ${where.join(' AND ')}
         ORDER BY sr.created_at DESC LIMIT 100`,
        params
      )
    );
    return { serviceRequests: requests };
  }

  static async createServiceRequest(data, user, req = null) {
    const role = this.enforceRoles(user, CRM_FULL_ROLES, 'create guest service request');
    if (!data.guestId || !data.category || !data.description) {
      throw new ValidationError('guestId, category, and description are required.');
    }
    const propId = this.resolvePropertyScope(user, data.propertyId) || parseInt(data.propertyId, 10);
    if (!propId) throw new ValidationError('propertyId is required.');

    const code = makeCode('BFA-SR');
    const cat = String(data.category).toUpperCase();
    const prio = String(data.priority || 'NORMAL').toUpperCase();
    let linkedHkId = null;
    let linkedMaintId = null;
    let dept = data.assignedDepartment || null;

    // Integrate with existing Stage 2.6 Housekeeping or Stage 2.5 Maintenance
    if (['EXTRA_CLEANING', 'LINEN_REPLACEMENT', 'ADDITIONAL_AMENITIES'].includes(cat) && data.apartmentId) {
      dept = dept || 'HOUSEKEEPING';
      const hkCode = makeCode('HK-SR');
      const hkRes = rowsOf(
        await pool.query(
          `INSERT INTO housekeeping_tasks (task_code, property_id, apartment_id, reservation_id, guest_id, category, priority, status, instructions, created_by_id)
           VALUES (?, ?, ?, ?, ?, 'STAYOVER_SERVICE', ?, 'UNASSIGNED', ?, ?) RETURNING id`,
          [hkCode, propId, data.apartmentId, data.reservationId || null, data.guestId, prio, `[CRM ${code}] ${data.description}`, user.id]
        )
      );
      linkedHkId = hkRes[0]?.id || null;
    } else if (['MAINTENANCE_ASSISTANCE', 'INTERNET_CONNECTIVITY', 'APPLIANCE_ISSUE'].includes(cat) && data.apartmentId) {
      dept = dept || 'MAINTENANCE';
      const mCode = makeCode('MNT-SR');
      const maintPrio = prio === 'URGENT' ? 'CRITICAL' : prio === 'NORMAL' ? 'MEDIUM' : prio;
      const mRes = rowsOf(
        await pool.query(
          `INSERT INTO maintenance_requests (issue_code, property_id, apartment_id, issue_title, description, priority, status)
           VALUES (?, ?, ?, ?, ?, ?, 'OPEN') RETURNING id`,
          [mCode, propId, data.apartmentId, `[CRM ${code}] ${cat}`, data.description, maintPrio]
        )
      );
      linkedMaintId = mRes[0]?.id || null;
    }

    const status = data.assignedToId ? 'ASSIGNED' : 'OPEN';
    const insRes = rowsOf(
      await pool.query(
        `INSERT INTO guest_service_requests
          (request_code, guest_id, reservation_id, property_id, apartment_id, category, description, priority, status,
           assigned_to_id, assigned_department, linked_housekeeping_task_id, linked_maintenance_request_id, created_by_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        [code, data.guestId, data.reservationId || null, propId, data.apartmentId || null, cat, data.description, prio, status, data.assignedToId || null, dept, linkedHkId, linkedMaintId, user.id]
      )
    );
    const created = insRes[0];

    await pool.query(
      'INSERT INTO guest_service_request_history (service_request_id, previous_status, new_status, changed_by_id, note) VALUES (?, NULL, ?, ?, ?)',
      [created.id, status, user.id, 'Service request created']
    );

    if (data.assignedToId) {
      await pool.query(
        `INSERT INTO notifications (recipient_id, title, message, category, source_entity_type, source_entity_id, is_read)
         VALUES (?, ?, ?, 'SYSTEM', 'guest_service_request', ?, 0)`,
        [data.assignedToId, `Assigned Service Request ${code}`, data.description, created.id]
      ).catch(() => {});
    }

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'GUEST_SERVICE_REQUEST_CREATED',
      entityType: 'guest_service_request',
      entityId: created.id,
      newValues: { requestCode: code, category: cat, linkedHkId, linkedMaintId },
    }).catch(() => {});

    return created;
  }

  static async updateServiceRequestStatus(id, { status, assignedToId, resolutionNotes, guestConfirmed }, user, req = null) {
    const role = this.enforceRoles(user, [...CRM_FULL_ROLES, 'STAFF'], 'update guest service request');
    const propId = this.resolvePropertyScope(user, null);

    const rows = rowsOf(await pool.query('SELECT * FROM guest_service_requests WHERE id = ?', [id]));
    if (!rows.length) throw new NotFoundError(`Service request #${id} not found.`);
    const existing = rows[0];

    if (role === 'STAFF' && Number(existing.assigned_to_id) !== Number(user.id)) {
      throw new ForbiddenError('Access denied: STAFF can only update service requests assigned to them.');
    }
    if (propId && Number(existing.property_id) !== propId) {
      throw new ForbiddenError('Access denied: Service request belongs to another property.');
    }

    const nextStatus = status ? String(status).toUpperCase() : existing.status;
    const allowedStatuses = ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'PENDING_GUEST', 'RESOLVED', 'CANCELLED'];
    if (!allowedStatuses.includes(nextStatus)) throw new ValidationError('Invalid service request status.');

    const resolvedAt = nextStatus === 'RESOLVED' ? new Date() : existing.resolved_at;
    const nextAssignee = assignedToId !== undefined ? assignedToId : existing.assigned_to_id;

    await pool.query(
      `UPDATE guest_service_requests
       SET status = ?, assigned_to_id = ?, resolution_notes = COALESCE(?, resolution_notes),
           guest_confirmed = COALESCE(?, guest_confirmed),
           guest_confirmed_at = CASE WHEN ? = TRUE AND guest_confirmed_at IS NULL THEN CURRENT_TIMESTAMP ELSE guest_confirmed_at END,
           resolved_by_id = CASE WHEN ? = 'RESOLVED' THEN ? ELSE resolved_by_id END,
           resolved_at = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [nextStatus, nextAssignee, resolutionNotes || null, guestConfirmed ?? null, guestConfirmed ?? false, nextStatus, user.id, resolvedAt, id]
    );

    await pool.query(
      'INSERT INTO guest_service_request_history (service_request_id, previous_status, new_status, changed_by_id, note) VALUES (?, ?, ?, ?, ?)',
      [id, existing.status, nextStatus, user.id, resolutionNotes || `Status updated to ${nextStatus}`]
    );

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'GUEST_SERVICE_REQUEST_UPDATED',
      entityType: 'guest_service_request',
      entityId: id,
      newValues: { previousStatus: existing.status, newStatus: nextStatus },
    }).catch(() => {});

    return rowsOf(await pool.query('SELECT * FROM guest_service_requests WHERE id = ?', [id]))[0];
  }

  // ─── 6. FEEDBACK & COMPLAINTS ───────────────────────────────────────────
  static async listFeedback(query, user) {
    this.enforceRoles(user, CRM_FULL_ROLES, 'view guest feedback');
    const propId = this.resolvePropertyScope(user, query.propertyId);
    const items = rowsOf(
      await pool.query(
        `SELECT gf.*, g.display_name AS guest_name, g.guest_reference, r.reservation_code, p.name AS property_name
         FROM guest_feedback gf
         JOIN guests g ON g.id = gf.guest_id
         JOIN reservations r ON r.id = gf.reservation_id
         JOIN properties p ON p.id = gf.property_id
         WHERE 1=1 ${propId ? 'AND gf.property_id = ?' : ''}
         ORDER BY gf.submitted_at DESC LIMIT 100`,
        propId ? [propId] : []
      )
    );
    return { feedback: items };
  }

  static async submitFeedback(data, user, req = null) {
    const role = this.enforceRoles(user, CRM_FULL_ROLES, 'record guest feedback');
    const { guestId, reservationId, overallRating, cleanlinessRating, comfortRating, communicationRating, reviewText, isPublic } = data;
    if (!guestId || !reservationId || !overallRating) {
      throw new ValidationError('guestId, reservationId, and overallRating (1-5) are required.');
    }

    const resRows = rowsOf(await pool.query('SELECT id, property_id, apartment_id, status FROM reservations WHERE id = ?', [reservationId]));
    if (!resRows.length) throw new NotFoundError(`Reservation #${reservationId} not found.`);
    const resv = resRows[0];
    const propId = this.resolvePropertyScope(user, resv.property_id);
    if (propId && Number(resv.property_id) !== propId) {
      throw new ForbiddenError('Access denied: Reservation belongs to another property.');
    }

    const dupRows = rowsOf(await pool.query('SELECT id FROM guest_feedback WHERE reservation_id = ?', [reservationId]));
    if (dupRows.length) {
      throw new ConflictError(`Feedback has already been submitted for reservation #${reservationId}.`);
    }

    const code = makeCode('BFA-FB');
    const created = rowsOf(
      await pool.query(
        `INSERT INTO guest_feedback
          (feedback_code, guest_id, reservation_id, property_id, apartment_id, overall_rating, cleanliness_rating, comfort_rating, communication_rating, review_text, is_public)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        [code, guestId, reservationId, resv.property_id, resv.apartment_id, overallRating, cleanlinessRating || null, comfortRating || null, communicationRating || null, reviewText || null, Boolean(isPublic)]
      )
    )[0];

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'GUEST_FEEDBACK_SUBMITTED',
      entityType: 'guest_feedback',
      entityId: created.id,
      newValues: { feedbackCode: code, reservationId, overallRating },
    }).catch(() => {});

    return created;
  }

  static async listComplaints(query, user) {
    const role = this.enforceRoles(user, CRM_FULL_ROLES, 'view guest complaints');
    const propId = this.resolvePropertyScope(user, query.propertyId);
    const canSeeInternal = ['ADMIN', 'MANAGER'].includes(role);

    const items = rowsOf(
      await pool.query(
        `SELECT gc.id, gc.complaint_code, gc.guest_id, g.display_name AS guest_name, g.guest_reference,
                gc.reservation_id, gc.property_id, p.name AS property_name, gc.category, gc.subject, gc.description,
                gc.severity, gc.priority, gc.status, gc.assigned_to_id, gc.escalated_to_id, gc.escalated_at,
                gc.guest_facing_response, ${canSeeInternal ? 'gc.internal_notes,' : ''} gc.resolution_notes,
                gc.reopened_count, gc.created_at, gc.resolved_at
         FROM guest_complaints gc
         JOIN guests g ON g.id = gc.guest_id
         JOIN properties p ON p.id = gc.property_id
         WHERE 1=1 ${propId ? 'AND gc.property_id = ?' : ''}
         ORDER BY gc.created_at DESC LIMIT 100`,
        propId ? [propId] : []
      )
    );
    return { complaints: items };
  }

  static async createComplaint(data, user, req = null) {
    const role = this.enforceRoles(user, CRM_FULL_ROLES, 'register guest complaint');
    if (!data.guestId || !data.subject || !data.description) {
      throw new ValidationError('guestId, subject, and description are required.');
    }
    const propId = this.resolvePropertyScope(user, data.propertyId) || parseInt(data.propertyId, 10);
    if (!propId) throw new ValidationError('propertyId is required.');

    const code = makeCode('BFA-CMP');
    const created = rowsOf(
      await pool.query(
        `INSERT INTO guest_complaints
          (complaint_code, guest_id, reservation_id, property_id, apartment_id, category, subject, description,
           severity, priority, status, assigned_to_id, internal_notes, created_by_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?, ?) RETURNING *`,
        [
          code,
          data.guestId,
          data.reservationId || null,
          propId,
          data.apartmentId || null,
          String(data.category || 'GENERAL').toUpperCase(),
          data.subject,
          data.description,
          String(data.severity || 'MEDIUM').toUpperCase(),
          String(data.priority || 'NORMAL').toUpperCase(),
          data.assignedToId || null,
          ['ADMIN', 'MANAGER'].includes(role) ? (data.internalNotes || null) : null,
          user.id,
        ]
      )
    )[0];

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'GUEST_COMPLAINT_REGISTERED',
      entityType: 'guest_complaint',
      entityId: created.id,
      newValues: { complaintCode: code, severity: created.severity },
    }).catch(() => {});

    return created;
  }

  static async updateComplaint(id, { action, escalatedToId, escalationReason, guestFacingResponse, internalNotes, resolutionNotes, reopenReason }, user, req = null) {
    const role = this.enforceRoles(user, CRM_MANAGE_ROLES, 'manage guest complaint');
    const propId = this.resolvePropertyScope(user, null);

    const rows = rowsOf(await pool.query('SELECT * FROM guest_complaints WHERE id = ?', [id]));
    if (!rows.length) throw new NotFoundError(`Complaint #${id} not found.`);
    const existing = rows[0];
    if (propId && Number(existing.property_id) !== propId) {
      throw new ForbiddenError('Access denied: Complaint belongs to another property.');
    }

    const act = String(action || '').toUpperCase();
    let nextStatus = existing.status;
    if (act === 'ESCALATE') nextStatus = 'ESCALATED';
    else if (act === 'RESOLVE') nextStatus = 'RESOLVED';
    else if (act === 'REOPEN') nextStatus = 'REOPENED';
    else if (act === 'INVESTIGATE') nextStatus = 'INVESTIGATING';
    else if (act === 'CLOSE') nextStatus = 'CLOSED';

    await pool.query(
      `UPDATE guest_complaints
       SET status = ?,
           escalated_to_id = COALESCE(?, escalated_to_id),
           escalated_at = CASE WHEN ? = 'ESCALATED' THEN CURRENT_TIMESTAMP ELSE escalated_at END,
           escalation_reason = COALESCE(?, escalation_reason),
           guest_facing_response = COALESCE(?, guest_facing_response),
           internal_notes = COALESCE(?, internal_notes),
           resolution_notes = COALESCE(?, resolution_notes),
           reopen_reason = COALESCE(?, reopen_reason),
           reopened_count = CASE WHEN ? = 'REOPENED' THEN reopened_count + 1 ELSE reopened_count END,
           resolved_by_id = CASE WHEN ? = 'RESOLVED' THEN ? ELSE resolved_by_id END,
           resolved_at = CASE WHEN ? = 'RESOLVED' THEN CURRENT_TIMESTAMP ELSE resolved_at END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [
        nextStatus,
        escalatedToId || null,
        nextStatus,
        escalationReason || null,
        guestFacingResponse || null,
        ['ADMIN', 'MANAGER'].includes(role) ? (internalNotes || null) : null,
        resolutionNotes || null,
        reopenReason || null,
        nextStatus,
        nextStatus,
        user.id,
        nextStatus,
        id,
      ]
    );

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: `GUEST_COMPLAINT_${act || 'UPDATED'}`,
      entityType: 'guest_complaint',
      entityId: id,
      newValues: { previousStatus: existing.status, newStatus: nextStatus },
    }).catch(() => {});

    return rowsOf(await pool.query('SELECT * FROM guest_complaints WHERE id = ?', [id]))[0];
  }

  // ─── 7. LOYALTY & RETENTION ──────────────────────────────────────────────
  static async listLoyaltyTiers(user) {
    this.enforceRoles(user, CRM_FULL_ROLES, 'view loyalty tiers');
    const tiers = rowsOf(await pool.query('SELECT * FROM loyalty_tiers ORDER BY sort_order ASC'));
    return { tiers };
  }

  static async saveLoyaltyTier(data, user, req = null) {
    const role = this.enforceRoles(user, ['ADMIN'], 'configure loyalty tiers');
    const { tierCode, tierName, minCompletedStays, benefitsDescription, perks } = data;
    if (!tierCode || !tierName) throw new ValidationError('tierCode and tierName are required.');

    const res = rowsOf(
      await pool.query(
        `INSERT INTO loyalty_tiers (tier_code, tier_name, min_completed_stays, benefits_description, perks_json)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (tier_code) DO UPDATE SET
           tier_name = EXCLUDED.tier_name,
           min_completed_stays = EXCLUDED.min_completed_stays,
           benefits_description = EXCLUDED.benefits_description,
           perks_json = EXCLUDED.perks_json,
           updated_at = CURRENT_TIMESTAMP
         RETURNING *`,
        [String(tierCode).toUpperCase(), tierName, parseInt(minCompletedStays, 10) || 0, benefitsDescription || '', JSON.stringify(perks || [])]
      )
    )[0];

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'LOYALTY_TIER_CONFIGURED',
      entityType: 'loyalty_tier',
      entityId: res.id,
      newValues: { tierCode: res.tier_code, minCompletedStays: res.min_completed_stays },
    }).catch(() => {});

    return res;
  }

  static async syncAndGetGuestLoyalty(guestId, guestEmail) {
    const [resStats, tiersRows, existingMem] = await Promise.all([
      pool.query(
        `SELECT COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS completed_stays,
                MAX(check_out_date) FILTER (WHERE status = 'COMPLETED') AS last_stay,
                MIN(check_in_date) FILTER (WHERE status IN ('CONFIRMED', 'CHECKED_IN') AND check_in_date >= CURRENT_DATE) AS next_stay
         FROM reservations WHERE (guest_id = ? OR LOWER(tenant_email) = LOWER(?)) AND status != 'CANCELLED'`,
        [guestId, guestEmail || '']
      ),
      pool.query('SELECT * FROM loyalty_tiers WHERE is_active = TRUE ORDER BY min_completed_stays DESC'),
      pool.query('SELECT * FROM guest_loyalty_memberships WHERE guest_id = ?', [guestId]),
    ]);

    const stats = rowsOf(resStats)[0] || {};
    const completed = Number(stats.completed_stays || 0);
    const tiers = rowsOf(tiersRows);
    const eligibleTier = tiers.find((t) => completed >= Number(t.min_completed_stays)) || tiers[tiers.length - 1] || { id: null, tier_code: 'STANDARD', tier_name: 'Standard Member' };
    const segment = completed >= 5 ? 'VIP' : completed >= 2 ? 'REPEAT' : 'NEW';
    const prev = rowsOf(existingMem)[0];

    await pool.query(
      `INSERT INTO guest_loyalty_memberships (guest_id, tier_id, tier_code, total_completed_stays, last_stay_date, next_reservation_date, segment)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (guest_id) DO UPDATE SET
         tier_id = EXCLUDED.tier_id,
         tier_code = EXCLUDED.tier_code,
         total_completed_stays = EXCLUDED.total_completed_stays,
         last_stay_date = EXCLUDED.last_stay_date,
         next_reservation_date = EXCLUDED.next_reservation_date,
         segment = EXCLUDED.segment,
         updated_at = CURRENT_TIMESTAMP`,
      [guestId, eligibleTier.id || null, eligibleTier.tier_code, completed, stats.last_stay || null, stats.next_stay || null, segment]
    );

    if (prev && prev.tier_code !== eligibleTier.tier_code) {
      await pool.query(
        'INSERT INTO guest_loyalty_history (guest_id, previous_tier_code, new_tier_code, reason) VALUES (?, ?, ?, ?)',
        [guestId, prev.tier_code, eligibleTier.tier_code, `Auto-evaluated from ${completed} completed stays`]
      );
    }

    return {
      tierCode: eligibleTier.tier_code,
      tierName: eligibleTier.tier_name,
      benefitsDescription: eligibleTier.benefits_description,
      perks: eligibleTier.perks_json || [],
      totalCompletedStays: completed,
      lastStayDate: stats.last_stay || null,
      nextReservationDate: stats.next_stay || null,
      segment,
    };
  }

  // ─── 8. COMMUNICATION AUTOMATION TEMPLATES & IDEMPOTENT DISPATCH ────────
  static async listAutomationTemplates(user) {
    this.enforceRoles(user, CRM_MANAGE_ROLES, 'view guest communication templates');
    const templates = rowsOf(await pool.query('SELECT * FROM guest_communication_templates ORDER BY id ASC'));
    return { templates };
  }

  static async updateAutomationTemplate(eventKey, { isEnabled, subjectTemplate, bodyTemplate }, user, req = null) {
    const role = this.enforceRoles(user, ['ADMIN'], 'configure guest communication automation');
    const key = String(eventKey).toUpperCase();
    const rows = rowsOf(await pool.query('SELECT * FROM guest_communication_templates WHERE event_key = ?', [key]));
    if (!rows.length) throw new NotFoundError(`Template '${key}' not found.`);

    const updated = rowsOf(
      await pool.query(
        `UPDATE guest_communication_templates
         SET is_enabled = COALESCE(?, is_enabled),
             subject_template = COALESCE(?, subject_template),
             body_template = COALESCE(?, body_template),
             updated_by_id = ?, updated_at = CURRENT_TIMESTAMP
         WHERE event_key = ? RETURNING *`,
        [isEnabled ?? null, subjectTemplate || null, bodyTemplate || null, user.id, key]
      )
    )[0];

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'CRM_AUTOMATION_TEMPLATE_UPDATED',
      entityType: 'guest_communication_template',
      entityId: updated.id,
      newValues: { eventKey: key, isEnabled: updated.is_enabled },
    }).catch(() => {});

    return updated;
  }

  static async triggerAutomationEvent({ eventKey, guestId, reservationId, idempotencyKey, variables = {} }, user) {
    const key = String(eventKey).toUpperCase();
    const idem = idempotencyKey || `${key}:${guestId || '0'}:${reservationId || '0'}`;

    const existing = rowsOf(await pool.query('SELECT * FROM guest_communication_dispatches WHERE idempotency_key = ?', [idem]));
    if (existing.length) {
      return { deduplicated: true, dispatch: existing[0] };
    }

    const tplRows = rowsOf(await pool.query('SELECT * FROM guest_communication_templates WHERE event_key = ?', [key]));
    if (!tplRows.length) throw new NotFoundError(`Template '${key}' not found.`);
    const tpl = tplRows[0];

    if (!tpl.is_enabled) {
      const skipped = rowsOf(
        await pool.query(
          `INSERT INTO guest_communication_dispatches (idempotency_key, event_key, guest_id, reservation_id, channel, delivery_status, message_preview)
           VALUES (?, ?, ?, ?, ?, 'SKIPPED_DISABLED', ?) RETURNING *`,
          [idem, key, guestId || null, reservationId || null, tpl.channel, 'Template disabled']
        )
      )[0];
      return { deduplicated: false, dispatch: skipped };
    }

    let rendered = tpl.body_template;
    for (const [k, v] of Object.entries(variables)) {
      rendered = rendered.replace(new RegExp(`{{${k}}}`, 'g'), String(v ?? ''));
    }

    // Channel honesty: only IN_APP notifications are active unless external SMTP/SMS/WhatsApp provider is configured
    const deliveryStatus = tpl.channel === 'IN_APP' ? 'IN_APP_SENT' : 'PROVIDER_NOT_CONFIGURED';
    if (deliveryStatus === 'IN_APP_SENT' && user?.id) {
      await pool.query(
        `INSERT INTO notifications (recipient_id, title, message, category, source_entity_type, source_entity_id, is_read)
         VALUES (?, ?, ?, 'SYSTEM', 'crm_automation', ?, 0)`,
        [user.id, tpl.subject_template, rendered, reservationId || guestId || null]
      ).catch(() => {});
    }

    const dispatch = rowsOf(
      await pool.query(
        `INSERT INTO guest_communication_dispatches (idempotency_key, event_key, guest_id, reservation_id, channel, delivery_status, recipient_user_id, message_preview)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        [idem, key, guestId || null, reservationId || null, tpl.channel, deliveryStatus, user?.id || null, rendered.slice(0, 500)]
      )
    )[0];

    return { deduplicated: false, dispatch };
  }

  // ─── 9. CRM REPORTS & EXPORTS (Role-filtered, zero financial leak) ──────
  static async generateReport({ reportType = 'activity', propertyId }, user) {
    const role = this.enforceRoles(user, CRM_SUMMARY_ROLES, 'view CRM reports');
    const propId = this.resolvePropertyScope(user, propertyId);
    const type = String(reportType).toLowerCase();
    const pFilter = propId ? 'AND property_id = ?' : '';
    const pParams = propId ? [propId] : [];

    if (type === 'retention' || type === 'repeat_guests') {
      const rows = rowsOf(
        await pool.query(
          `SELECT COUNT(*) FILTER (WHERE stay_cnt >= 2)::int AS repeat_guests,
                  COUNT(*) FILTER (WHERE stay_cnt = 1)::int AS first_time_guests,
                  ROUND(AVG(stay_cnt)::numeric, 2) AS avg_stays_per_guest
           FROM (
             SELECT g.id, COUNT(r.id) AS stay_cnt
             FROM guests g JOIN reservations r ON (r.guest_id = g.id OR LOWER(r.tenant_email) = LOWER(g.email))
             WHERE g.is_merged = FALSE AND r.status != 'CANCELLED' ${propId ? 'AND r.property_id = ?' : ''}
             GROUP BY g.id
           ) sub`,
          pParams
        )
      );
      return { reportType: type, propertyScopeId: propId, summary: rows[0] || {} };
    }

    if (type === 'feedback') {
      const rows = rowsOf(
        await pool.query(
          `SELECT p.name AS property_name, COUNT(gf.id)::int AS responses,
                  ROUND(AVG(gf.overall_rating)::numeric, 2) AS avg_overall,
                  ROUND(AVG(gf.cleanliness_rating)::numeric, 2) AS avg_cleanliness,
                  ROUND(AVG(gf.communication_rating)::numeric, 2) AS avg_communication
           FROM properties p LEFT JOIN guest_feedback gf ON gf.property_id = p.id
           WHERE 1=1 ${propId ? 'AND p.id = ?' : ''}
           GROUP BY p.id, p.name ORDER BY p.name`,
          pParams
        )
      );
      return { reportType: type, propertyScopeId: propId, properties: rows };
    }

    if (type === 'complaints') {
      const rows = rowsOf(
        await pool.query(
          `SELECT status, severity, COUNT(*)::int AS count,
                  ROUND(AVG(EXTRACT(EPOCH FROM (resolved_at - created_at)) / 3600.0) FILTER (WHERE resolved_at IS NOT NULL), 1) AS avg_resolution_hours
           FROM guest_complaints WHERE 1=1 ${pFilter}
           GROUP BY status, severity`,
          pParams
        )
      );
      return { reportType: type, propertyScopeId: propId, breakdown: rows };
    }

    if (type === 'service_requests') {
      const rows = rowsOf(
        await pool.query(
          `SELECT category, status, COUNT(*)::int AS count
           FROM guest_service_requests WHERE 1=1 ${pFilter}
           GROUP BY category, status`,
          pParams
        )
      );
      return { reportType: type, propertyScopeId: propId, breakdown: rows };
    }

    if (type === 'communications') {
      const rows = rowsOf(
        await pool.query(
          `SELECT status, COUNT(*)::int AS count,
                  ROUND(AVG(EXTRACT(EPOCH FROM (first_response_at - submitted_at)) / 60.0) FILTER (WHERE first_response_at IS NOT NULL), 1) AS avg_response_mins
           FROM contact_inquiries WHERE 1=1 ${pFilter}
           GROUP BY status`,
          pParams
        )
      );
      return { reportType: type, propertyScopeId: propId, breakdown: rows };
    }

    if (type === 'property_experience') {
      const rows = rowsOf(
        await pool.query(
          `SELECT p.id AS property_id, p.name AS property_name,
                  (SELECT COUNT(*)::int FROM reservations r WHERE r.property_id = p.id AND r.status = 'COMPLETED') AS completed_stays,
                  (SELECT ROUND(AVG(gf.overall_rating)::numeric, 2) FROM guest_feedback gf WHERE gf.property_id = p.id) AS avg_rating,
                  (SELECT COUNT(*)::int FROM guest_complaints gc WHERE gc.property_id = p.id AND gc.status NOT IN ('RESOLVED', 'CLOSED')) AS open_complaints
           FROM properties p WHERE 1=1 ${propId ? 'AND p.id = ?' : ''} ORDER BY p.name`,
          pParams
        )
      );
      return { reportType: type, propertyScopeId: propId, properties: rows };
    }

    // Default: activity
    const dash = await this.getDashboard({ propertyId }, user);
    return { reportType: 'activity', propertyScopeId: propId, roleScope: role, metrics: dash.metrics };
  }

  static async exportReport({ reportType = 'activity', format = 'csv', propertyId }, user, req = null) {
    const role = this.enforceRoles(user, CRM_SUMMARY_ROLES, 'export CRM reports');
    if (role === 'RECEPTIONIST') {
      throw new ForbiddenError('Access denied: RECEPTIONIST cannot export bulk CRM reports.');
    }
    const fmt = String(format).toLowerCase();
    if (!['csv', 'pdf'].includes(fmt)) throw new ValidationError('format must be csv or pdf.');

    const payload = await this.generateReport({ reportType, propertyId }, user);

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'CRM_REPORT_EXPORTED',
      entityType: 'crm_report',
      entityId: reportType,
      newValues: { reportType, format: fmt, propertyScopeId: payload.propertyScopeId },
    }).catch(() => {});

    if (fmt === 'csv') {
      const safeCell = (v) => {
        const s = String(v ?? '');
        const clean = /^[=+\-@]/.test(s) ? `'${s}` : s;
        return `"${clean.replace(/"/g, '""')}"`;
      };
      const lines = [`"CRM Report",${safeCell(reportType.toUpperCase())}`, `"Generated At",${safeCell(new Date().toISOString())}`, '', '"Key","Value"'];
      const walk = (obj, p = '') => {
        for (const [k, v] of Object.entries(obj || {})) {
          if (v !== null && typeof v === 'object' && !Array.isArray(v)) walk(v, `${p}${k}.`);
          else if (Array.isArray(v)) lines.push(`${safeCell(`${p}${k}`)},${safeCell(JSON.stringify(v))}`);
          else lines.push(`${safeCell(`${p}${k}`)},${safeCell(v)}`);
        }
      };
      walk(payload);
      const { buildDownloadFilename } = require('../../core/utils/downloadFilename');
      const crmTitles = {
        feedback: 'Guest_Feedback_Report',
        complaints: 'Guest_Complaints_Report',
        profiles: 'Guest_CRM_Directory_Report',
        guests: 'Guest_CRM_Directory_Report',
        activity: 'Guest_CRM_Activity_Report',
      };
      const filename = buildDownloadFilename({
        title: crmTitles[String(reportType).toLowerCase()] || `Guest_CRM_${reportType}_Report`,
        filter: payload.propertyScopeId ? `Property_${payload.propertyScopeId}` : '',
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
      doc.fontSize(16).text('BFA APARTMENTS — GUEST CRM REPORT');
      doc.fontSize(12).text(`Report Type: ${reportType.toUpperCase()}`);
      doc.fontSize(10).text(`Generated By: ${user.name || user.email} (${role})`);
      doc.moveDown(1);
      doc.fontSize(9.5).text(JSON.stringify(payload, null, 2));
      doc.end();
    });
    const { buildDownloadFilename } = require('../../core/utils/downloadFilename');
    const crmTitles = {
      feedback: 'Guest_Feedback_Report',
      complaints: 'Guest_Complaints_Report',
      profiles: 'Guest_CRM_Directory_Report',
      guests: 'Guest_CRM_Directory_Report',
      activity: 'Guest_CRM_Activity_Report',
    };
    const filename = buildDownloadFilename({
      title: crmTitles[String(reportType).toLowerCase()] || `Guest_CRM_${reportType}_Report`,
      filter: payload.propertyScopeId ? `Property_${payload.propertyScopeId}` : '',
      extension: 'pdf',
    });
    return { contentType: 'application/pdf', filename, buffer: pdfBuf };
  }
}

module.exports = CrmService;
