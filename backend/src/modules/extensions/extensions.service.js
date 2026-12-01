const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const pool = require('../../db/pool');
const AuditService = require('../../core/audit/audit.service');
const ChatService = require('../chat/chat.service');
const ChatRepository = require('../chat/chat.repository');
const NotificationsService = require('../notifications/notifications.service');
const { validateImageUpload } = require('../../utils/fileSignatureValidator');
const {
  ValidationError,
  ConflictError,
  NotFoundError,
  ForbiddenError,
} = require('../../core/errors/apiError');

const MANAGER_APPROVAL_ROLES = ['MANAGER', 'OPERATIONS_MANAGER', 'ADMIN', 'SUPER_ADMIN'];
const STAFF_VIEW_ROLES = ['RECEPTIONIST', 'MANAGER', 'OPERATIONS_MANAGER', 'ADMIN', 'OWNER', 'SUPER_ADMIN'];

function toIsoDate(val) {
  if (!val) return '';
  if (val instanceof Date) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(val).slice(0, 10);
}

function addDaysIso(dateStr, days) {
  const d = new Date(`${toIsoDate(dateStr)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().split('T')[0];
}

function diffDays(startStr, endStr) {
  const a = new Date(`${toIsoDate(startStr)}T00:00:00Z`);
  const b = new Date(`${toIsoDate(endStr)}T00:00:00Z`);
  return Math.round((b - a) / (1000 * 60 * 60 * 24));
}

function isPastCheckoutDeadline(checkOutDateStr) {
  const iso = toIsoDate(checkOutDateStr);
  // Check against Africa/Lagos (WAT = UTC+1) 12:00 PM checkout deadline
  const deadlineUtc = new Date(`${iso}T11:00:00Z`); // 12:00 WAT = 11:00 UTC
  return Date.now() > deadlineUtc.getTime();
}

class ExtensionsService {
  static validatePropertyScope(user, propertyId) {
    if (!user) return;
    const role = (user.role || '').toUpperCase();
    if (['SUPER_ADMIN', 'ADMIN', 'OWNER'].includes(role)) return;
    if (['MANAGER', 'OPERATIONS_MANAGER', 'RECEPTIONIST', 'STAFF'].includes(role)) {
      if (!user.propertyId || String(user.propertyId) !== String(propertyId)) {
        throw new ForbiddenError(`Access denied: You are only authorized for Property #${user.propertyId}.`);
      }
    }
  }

  static async generateUniqueExtensionRef() {
    const year = new Date().getUTCFullYear();
    const rows = await pool.query(
      `SELECT COUNT(*) AS cnt FROM stay_extensions WHERE extension_reference LIKE ?`,
      [`BFA-EXT-${year}-%`]
    );
    let seq = parseInt(rows[0]?.cnt || 0, 10) + 1;
    for (let i = 0; i < 10; i++) {
      const candidate = `BFA-EXT-${year}-${String(seq + i).padStart(5, '0')}`;
      const exists = await pool.query('SELECT id FROM stay_extensions WHERE extension_reference = ? LIMIT 1', [candidate]);
      if (exists.length === 0) return candidate;
    }
    return `BFA-EXT-${year}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  }

  static async recordAudit(extensionId, { action, actorRole, actorUserId, actorName, details = null }) {
    await pool.query(
      `INSERT INTO stay_extension_audit_logs (extension_id, action, actor_role, actor_user_id, actor_name, details_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [extensionId, action, actorRole || null, actorUserId || null, actorName || null, details ? JSON.stringify(details) : null]
    );
  }

  static async notifyManagersAndReceptionist({ extension, eventTitle, messageBody }) {
    try {
      const managers = await pool.query(
        `SELECT id, name, role, property_id FROM users
         WHERE UPPER(role) IN ('MANAGER', 'OPERATIONS_MANAGER', 'ADMIN', 'SUPER_ADMIN')
           AND status = 'ACTIVE'
           AND (property_id IS NULL OR property_id = ?)
         ORDER BY CASE WHEN UPPER(role) IN ('MANAGER', 'OPERATIONS_MANAGER') THEN 0 ELSE 1 END, id ASC`,
        [extension.property_id]
      );
      const managerList = managers || [];
      const managerIds = managerList.map((m) => Number(m.id)).filter((id) => id > 0);
      const senderCandidate = managerList[0] || { id: 1, role: 'MANAGER', name: 'BFA Extensions' };
      let fallbackExecs = [];
      if (managerList.length < 2) {
        fallbackExecs = await pool.query(
          `SELECT id, name, role, property_id FROM users
           WHERE status = 'ACTIVE' AND id != ? AND UPPER(role) IN ('SUPER_ADMIN', 'ADMIN', 'OWNER', 'MANAGER', 'OPERATIONS_MANAGER')
           ORDER BY CASE WHEN UPPER(role) IN ('ADMIN', 'SUPER_ADMIN') THEN 0 ELSE 1 END, id ASC
           LIMIT 3`,
          [senderCandidate.id]
        );
      }
      const groupParticipantIds = Array.from(
        new Set([...managerIds, ...fallbackExecs.map((u) => Number(u.id))])
      ).filter((id) => id > 0);
      const deepLinkUrl = `/app/front-office?tab=EXTENSIONS&ext=${encodeURIComponent(extension.extension_reference)}`;
      const extMeta = {
        heading: extension.is_overdue_at_request ? 'OVERDUE STAY EXTENSION' : 'STAY EXTENSION REQUEST',
        actionLabel: 'OPEN STAY EXTENSIONS',
        extensionId: extension.id,
        extensionReference: extension.extension_reference,
        reservationCode: extension.original_reservation_code,
        propertyId: extension.property_id,
      };
      const extPriority = extension.is_overdue_at_request ? 'CRITICAL' : 'HIGH';

      if (groupParticipantIds.length >= 2 && senderCandidate?.id) {
        try {
          const groupThread = await ChatRepository.findOrCreateManagementGroupThread(senderCandidate, groupParticipantIds);
          if (groupThread?.id) {
            await ChatService.publishSystemEventMessage({
              threadId: groupThread.id,
              actorUser: senderCandidate,
              eventType: 'STAY_EXTENSION_EVENT',
              eventReferenceId: `EXT:${extension.extension_reference}:MGMT`,
              content: `${eventTitle}\n${messageBody}`,
              contextEntityType: null,
              contextEntityId: null,
              deepLinkUrl,
              metadata: extMeta,
              priority: extPriority,
            }).catch(() => {});
          }
        } catch {
          // Non-fatal
        }
      }

      const senderPool = [...managerList, ...fallbackExecs];
      for (const mgr of managerList) {
        const distinctSender = senderPool.find((m) => Number(m.id) !== Number(mgr.id));
        if (!distinctSender) continue;
        try {
          const thread = await ChatRepository.findOrCreateDirectThread(distinctSender.id, mgr.id);
          if (!thread?.id) continue;

          await ChatService.publishSystemEventMessage({
            threadId: thread.id,
            actorUser: distinctSender,
            eventType: 'STAY_EXTENSION_EVENT',
            eventReferenceId: `EXT:${extension.extension_reference}:U:${mgr.id}`,
            content: `${eventTitle}\n${messageBody}`,
            contextEntityType: null,
            contextEntityId: null,
            deepLinkUrl,
            metadata: extMeta,
            priority: extPriority,
          }).catch(() => {});
        } catch {
          // Non-fatal per recipient
        }
      }

      if (extension.assigned_receptionist_id) {
        await NotificationsService.dispatchNotification({
          recipientId: extension.assigned_receptionist_id,
          propertyId: extension.property_id,
          title: eventTitle,
          message: messageBody,
          category: 'RESERVATION',
          priority: extension.is_overdue_at_request ? 'CRITICAL' : 'HIGH',
          sourceEntityType: 'stay_extension',
          sourceEntityId: String(extension.id),
          linkUrl: `/app/front-office?tab=EXTENSIONS&ext=${encodeURIComponent(extension.extension_reference)}`,
        }).catch(() => {});
      }
    } catch {
      // Non-fatal notification delivery
    }
  }

  /**
   * 1. Create Stay Extension Request (Guest via Public Contact Desk OR Receptionist via Front Office)
   */
  static async createExtensionRequest(payload, actorUser = null, req = null) {
    const {
      reservationCode,
      reservationId,
      guestEmail,
      guestPhone,
      requestedCheckOutDate,
      requestedNights = 1,
      reason,
      receptionistNotes,
      linkedInquiryId = null,
      linkedInquiryReference = null,
    } = payload;

    if (!reservationCode && !reservationId) {
      throw new ValidationError('Original reservation reference or ID is required.');
    }

    const resRows = await pool.query(
      `SELECT r.*, a.approved_rate_per_night, a.rate_per_night, a.unit_name, a.unit_number, a.status AS unit_status,
              p.name AS property_name, p.status AS property_status
       FROM reservations r
       JOIN apartments a ON a.id = r.apartment_id
       JOIN properties p ON p.id = r.property_id
       WHERE ${reservationId ? 'r.id = ?' : 'UPPER(r.reservation_code) = UPPER(?)'}
       LIMIT 1`,
      [reservationId || String(reservationCode).trim()]
    );
    if (!resRows || resRows.length === 0) {
      throw new NotFoundError('Reservation not found.');
    }
    const res = resRows[0];

    // Enforce guest identity verification when unauthenticated (public Contact Desk)
    if (!actorUser) {
      const em = String(guestEmail || '').trim().toLowerCase();
      const ph = String(guestPhone || '').replace(/\D/g, '');
      const resEm = String(res.tenant_email || '').trim().toLowerCase();
      const resPh = String(res.tenant_phone || '').replace(/\D/g, '');
      const emailOk = em && resEm && em === resEm;
      const phoneOk = ph && resPh && (resPh.endsWith(ph.slice(-7)) || ph.endsWith(resPh.slice(-7)));
      if (!emailOk && !phoneOk) {
        throw new ForbiddenError('Guest identity verification failed. Email or phone must match the reservation.');
      }
    } else {
      this.validatePropertyScope(actorUser, res.property_id);
    }

    // Eligibility check: completed/closed reservations cannot be extended
    if (['CHECKED_OUT', 'CANCELLED', 'DECLINED', 'NO_SHOW'].includes(res.status)) {
      throw new ValidationError(
        `Reservation #${res.reservation_code} is already ${res.status}. Please submit a new reservation instead.`
      );
    }

    const origOut = toIsoDate(res.check_out_date);
    const targetOut = requestedCheckOutDate
      ? toIsoDate(requestedCheckOutDate)
      : addDaysIso(origOut, 1);
    const nightsDiff = diffDays(origOut, targetOut);

    // Enforce BFA 1-night maximum stay policy per extension request
    if (nightsDiff !== 1 || Number(requestedNights) !== 1) {
      throw new ValidationError(
        'BFA enforces a strict 1-night maximum stay policy per booking and extension request. Additional nights require a separate approved extension or booking.'
      );
    }

    // Check apartment availability / conflicting upcoming reservations
    const conflicts = await pool.query(
      `SELECT id, reservation_code, check_in_date, check_out_date
       FROM reservations
       WHERE apartment_id = ?
         AND id != ?
         AND status IN ('CONFIRMED', 'CHECKED_IN', 'PENDING', 'PENDING_REVIEW', 'CLAIMED', 'AWAITING_ASSIGNMENT')
         AND check_in_date < ? AND check_out_date > ?
       LIMIT 1`,
      [res.apartment_id, res.id, targetOut, origOut]
    );
    if (conflicts.length > 0) {
      throw new ConflictError(
        `Extension rejected: Apartment has a conflicting upcoming reservation (#${conflicts[0].reservation_code}) for ${origOut} → ${targetOut}.`
      );
    }

    const approvedRate = Number(res.approved_rate_per_night ?? res.rate_per_night ?? 0);
    if (!approvedRate || approvedRate <= 0) {
      throw new ValidationError('Apartment does not have an approved nightly rate configured.');
    }

    const overdue = res.status === 'CHECKED_IN' && isPastCheckoutDeadline(origOut);
    const extensionReference = await this.generateUniqueExtensionRef();
    const roleStr = actorUser ? (actorUser.role || 'RECEPTIONIST').toUpperCase() : 'GUEST';

    const inserted = await pool.withTransaction(async (conn) => {
      // Lock reservation row so concurrent requests for the same stay serialize cleanly
      await conn.query('SELECT id FROM reservations WHERE id = ? FOR UPDATE', [res.id]);

      const dupRaw = await conn.query(
        `SELECT id, extension_reference FROM stay_extensions
         WHERE reservation_id = ? AND requested_check_out_date = ?
           AND status IN ('PENDING_MANAGER_REVIEW', 'APPROVED_AWAITING_GUEST', 'GUEST_ACCEPTED_AWAITING_PAYMENT')
         LIMIT 1`,
        [res.id, targetOut]
      );
      const dupPending = Array.isArray(dupRaw?.[0]) ? dupRaw[0] : dupRaw;
      if (dupPending && dupPending.length > 0) {
        throw new ConflictError(
          `An active extension request (${dupPending[0].extension_reference}) already exists for this stay.`
        );
      }

      const insRaw = await conn.query(
        `INSERT INTO stay_extensions (
           extension_reference, reservation_id, original_reservation_code,
           property_id, apartment_id, guest_id, guest_name, guest_email, guest_phone,
           original_check_in_date, original_check_out_date, requested_check_out_date,
           requested_nights, approved_nightly_rate, extension_total_amount,
           guest_reason, receptionist_notes, is_overdue_at_request,
           status, requested_by_role, requested_by_user_id, assigned_receptionist_id,
           linked_inquiry_id, linked_inquiry_reference
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_MANAGER_REVIEW', ?, ?, ?, ?, ?)
         RETURNING id`,
        [
          extensionReference,
          res.id,
          res.reservation_code,
          res.property_id,
          res.apartment_id,
          res.guest_id || null,
          res.tenant_name,
          res.tenant_email || guestEmail || null,
          res.tenant_phone || guestPhone || null,
          toIsoDate(res.check_in_date),
          origOut,
          targetOut,
          1,
          approvedRate,
          approvedRate,
          reason ? String(reason).trim().slice(0, 1000) : null,
          receptionistNotes ? String(receptionistNotes).trim().slice(0, 1000) : null,
          overdue,
          roleStr,
          actorUser?.id || null,
          res.assigned_staff_id || (roleStr === 'RECEPTIONIST' ? actorUser?.id : null),
          linkedInquiryId,
          linkedInquiryReference,
        ]
      );
      return Array.isArray(insRaw?.[0]) ? insRaw[0] : insRaw;
    });

    const extId = inserted[0]?.id || inserted[0]?.insertId || inserted.insertId;
    const ext = await this.getById(extId);

    await this.recordAudit(extId, {
      action: overdue ? 'OVERDUE_EXTENSION_REQUESTED' : 'EXTENSION_REQUESTED',
      actorRole: roleStr,
      actorUserId: actorUser?.id || null,
      actorName: actorUser?.name || res.tenant_name,
      details: {
        originalCheckOut: origOut,
        requestedCheckOut: targetOut,
        approvedNightlyRate: approvedRate,
        overdue,
        linkedInquiryReference,
      },
    });

    await AuditService.record({
      req,
      actorId: actorUser?.id || null,
      actorRole: roleStr,
      action: 'STAY_EXTENSION_REQUESTED',
      entityType: 'stay_extension',
      entityId: extensionReference,
      newValues: { reservationCode: res.reservation_code, targetOut, overdue },
    });

    await this.notifyManagersAndReceptionist({
      extension: ext,
      eventTitle: `${overdue ? '⚠️ OVERDUE ' : ''}Stay Extension Request: ${extensionReference}`,
      messageBody: `Guest ${res.tenant_name} (#${res.reservation_code}, Unit ${res.unit_number}) requested a 1-night extension (${origOut} → ${targetOut}). Rate: ₦${approvedRate.toLocaleString()}.`,
    });

    return ext;
  }

  static async getById(id, user = null) {
    const rows = await pool.query(
      `SELECT se.*, p.name AS property_name, p.code AS property_code,
              a.unit_number, a.unit_name, a.unit_type,
              u_rec.name AS receptionist_name,
              u_mgr.name AS manager_name,
              u_pay.name AS payment_verifier_name
       FROM stay_extensions se
       JOIN properties p ON p.id = se.property_id
       JOIN apartments a ON a.id = se.apartment_id
       LEFT JOIN users u_rec ON u_rec.id = se.assigned_receptionist_id
       LEFT JOIN users u_mgr ON u_mgr.id = se.reviewed_by_manager_id
       LEFT JOIN users u_pay ON u_pay.id = se.payment_verified_by_id
       WHERE se.id = ? LIMIT 1`,
      [id]
    );
    if (!rows || rows.length === 0) throw new NotFoundError(`Stay extension #${id} not found.`);
    const ext = rows[0];
    if (user) this.validatePropertyScope(user, ext.property_id);
    const logs = await pool.query(
      'SELECT * FROM stay_extension_audit_logs WHERE extension_id = ? ORDER BY created_at ASC',
      [ext.id]
    );
    return { ...ext, auditLogs: logs };
  }

  static async listExtensions(user, { propertyId, status, search } = {}) {
    if (!STAFF_VIEW_ROLES.includes((user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Unauthorized to view stay extensions.');
    }
    let sql = `
      SELECT se.*, p.name AS property_name, p.code AS property_code,
             a.unit_number, a.unit_name,
             u_rec.name AS receptionist_name,
             u_mgr.name AS manager_name
      FROM stay_extensions se
      JOIN properties p ON p.id = se.property_id
      JOIN apartments a ON a.id = se.apartment_id
      LEFT JOIN users u_rec ON u_rec.id = se.assigned_receptionist_id
      LEFT JOIN users u_mgr ON u_mgr.id = se.reviewed_by_manager_id
      WHERE 1=1
    `;
    const params = [];
    const role = (user.role || '').toUpperCase();
    if (['MANAGER', 'OPERATIONS_MANAGER', 'RECEPTIONIST', 'STAFF'].includes(role)) {
      if (!user.propertyId) return [];
      sql += ' AND se.property_id = ?';
      params.push(user.propertyId);
    } else if (propertyId && propertyId !== 'all') {
      sql += ' AND se.property_id = ?';
      params.push(propertyId);
    }
    if (status && status !== 'ALL') {
      sql += ' AND se.status = ?';
      params.push(status);
    }
    if (search && search.trim()) {
      const term = `%${search.trim()}%`;
      sql += ' AND (se.extension_reference LIKE ? OR se.original_reservation_code LIKE ? OR se.guest_name LIKE ?)';
      params.push(term, term, term);
    }
    sql += ' ORDER BY se.created_at DESC LIMIT 100';
    return pool.query(sql, params);
  }

  /**
   * 2. Manager / Operations Manager / Admin reviews & approves or rejects
   */
  static async reviewExtension(extensionId, { decision, rejectionReason, managerNotes, additionalCharges = 0, assignReceptionistId = null }, user, req = null) {
    const role = (user?.role || '').toUpperCase();
    if (!MANAGER_APPROVAL_ROLES.includes(role)) {
      throw new ForbiddenError('Only Managers, Operations Managers, or Admins may approve or reject extension requests.');
    }

    const ext = await this.getById(extensionId, user);
    if (ext.requested_by_user_id && Number(ext.requested_by_user_id) === Number(user.id)) {
      throw new ForbiddenError('Self-approval is prohibited. Another authorized Manager must review this request.');
    }

    const normDecision = String(decision || '').toUpperCase();
    if (!['APPROVED', 'REJECTED'].includes(normDecision)) {
      throw new ValidationError('Decision must be APPROVED or REJECTED.');
    }
    if (normDecision === 'REJECTED' && (!rejectionReason || !String(rejectionReason).trim())) {
      throw new ValidationError('Rejection reason is required when rejecting an extension request.');
    }

    const txResult = await pool.withTransaction(async (conn) => {
      const lockedRaw = await conn.query(
        'SELECT * FROM stay_extensions WHERE id = ? FOR UPDATE',
        [extensionId]
      );
      const lockedRows = Array.isArray(lockedRaw?.[0]) ? lockedRaw[0] : lockedRaw;
      const current = lockedRows?.[0];
      if (!current) throw new NotFoundError('Extension request not found.');
      if (current.status !== 'PENDING_MANAGER_REVIEW') {
        throw new ConflictError(`Extension ${current.extension_reference} has already been reviewed (${current.status}).`);
      }

      if (normDecision === 'REJECTED') {
        await conn.query(
          `UPDATE stay_extensions
           SET status = 'REJECTED', reviewed_by_manager_id = ?, reviewed_by_manager_role = ?,
               reviewed_at = CURRENT_TIMESTAMP, rejection_reason = ?, manager_notes = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [user.id, role, String(rejectionReason).trim(), managerNotes || null, extensionId]
        );
        return {
          current,
          auditAction: 'MANAGER_REJECTED',
          auditDetails: { rejectionReason },
        };
      }

      // Re-verify no conflicting reservation appeared before approval
      const conflictsRaw = await conn.query(
        `SELECT reservation_code FROM reservations
         WHERE apartment_id = ? AND id != ?
           AND status IN ('CONFIRMED', 'CHECKED_IN', 'PENDING', 'PENDING_REVIEW', 'CLAIMED', 'AWAITING_ASSIGNMENT')
           AND check_in_date < ? AND check_out_date > ?
         LIMIT 1`,
        [current.apartment_id, current.reservation_id, toIsoDate(current.requested_check_out_date), toIsoDate(current.original_check_out_date)]
      );
      const conflicts = Array.isArray(conflictsRaw?.[0]) ? conflictsRaw[0] : conflictsRaw;
      if (conflicts && conflicts.length > 0) {
        throw new ConflictError(`Cannot approve: Conflicting reservation #${conflicts[0].reservation_code} exists.`);
      }

      const extra = Math.max(0, Number(additionalCharges) || 0);
      const total = Number(current.approved_nightly_rate) * Number(current.requested_nights) + extra;

      await conn.query(
        `UPDATE stay_extensions
         SET status = 'APPROVED_AWAITING_GUEST',
             approved_check_out_date = requested_check_out_date,
             approved_nights = requested_nights,
             additional_charges = ?,
             extension_total_amount = ?,
             reviewed_by_manager_id = ?,
             reviewed_by_manager_role = ?,
             reviewed_at = CURRENT_TIMESTAMP,
             manager_notes = ?,
             assigned_receptionist_id = COALESCE(?, assigned_receptionist_id),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [extra, total, user.id, role, managerNotes || null, assignReceptionistId || null, extensionId]
      );

      return {
        current,
        auditAction: 'MANAGER_APPROVED_QUOTATION_ISSUED',
        auditDetails: { total, additionalCharges: extra, approvedCheckOut: current.requested_check_out_date },
      };
    });

    await this.recordAudit(extensionId, {
      action: txResult.auditAction,
      actorRole: role,
      actorUserId: user.id,
      actorName: user.name,
      details: txResult.auditDetails,
    });

    await AuditService.record({
      req,
      actorId: user.id,
      actorRole: role,
      action: `STAY_EXTENSION_${normDecision}`,
      entityType: 'stay_extension',
      entityId: txResult.current.extension_reference,
    });

    return this.getById(extensionId);
  }

  /**
   * 3. Guest (or Receptionist on guest's verified behalf) accepts or declines the quotation
   */
  static async respondToQuotation(extensionReference, { accessCode, bookingReference, guestEmail, guestPhone, decision, paymentMethod = 'BANK_TRANSFER' }, actorUser = null) {
    const rows = await pool.query(
      'SELECT * FROM stay_extensions WHERE UPPER(extension_reference) = UPPER(?) LIMIT 1',
      [String(extensionReference).trim()]
    );
    if (!rows || rows.length === 0) throw new NotFoundError('Extension request not found.');
    const ext = rows[0];

    if (!actorUser) {
      await this.verifyGuestIdentity(ext, { accessCode, bookingReference, guestEmail, guestPhone });
    } else {
      this.validatePropertyScope(actorUser, ext.property_id);
    }

    if (ext.status !== 'APPROVED_AWAITING_GUEST') {
      throw new ConflictError(`Quotation cannot be responded to in current status (${ext.status}).`);
    }

    const dec = String(decision || '').toUpperCase();
    if (!['ACCEPTED', 'DECLINED'].includes(dec)) {
      throw new ValidationError('Decision must be ACCEPTED or DECLINED.');
    }

    const nextStatus = dec === 'ACCEPTED' ? 'GUEST_ACCEPTED_AWAITING_PAYMENT' : 'DECLINED_BY_GUEST';
    const method = ['BANK_TRANSFER', 'PAY_AT_PROPERTY'].includes(String(paymentMethod).toUpperCase())
      ? String(paymentMethod).toUpperCase()
      : 'BANK_TRANSFER';

    await pool.query(
      `UPDATE stay_extensions
       SET guest_decision = ?, guest_decision_at = CURRENT_TIMESTAMP,
           status = ?, payment_method = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [dec, nextStatus, dec === 'ACCEPTED' ? method : ext.payment_method, ext.id]
    );

    await this.recordAudit(ext.id, {
      action: dec === 'ACCEPTED' ? 'GUEST_ACCEPTED_QUOTATION' : 'GUEST_DECLINED_QUOTATION',
      actorRole: actorUser ? actorUser.role : 'GUEST',
      actorUserId: actorUser?.id || null,
      actorName: actorUser?.name || ext.guest_name,
      details: { paymentMethod: method },
    });

    return this.getById(ext.id);
  }

  /**
   * 4. Submit Payment Proof / Verify Payment -> ONLY THEN confirm extension & update reservation checkout date
   */
  static async processPaymentAndConfirm(extensionId, { paymentMethod, transactionRef, proofBase64, proofFileName, proofMimeType, verifyPayment = false }, actorUser = null, req = null) {
    const ext = await this.getById(extensionId, actorUser);
    if (!['GUEST_ACCEPTED_AWAITING_PAYMENT', 'APPROVED_AWAITING_GUEST'].includes(ext.status)) {
      if (ext.status === 'CONFIRMED') {
        throw new ConflictError('This stay extension is already confirmed.');
      }
      throw new ConflictError(`Cannot process extension payment in status (${ext.status}). Manager approval and guest acceptance are required first.`);
    }
    if (ext.guest_decision !== 'ACCEPTED' && !actorUser) {
      throw new ValidationError('Guest acceptance of the quotation is required before payment.');
    }

    let proofPath = ext.payment_proof_path;
    let nextPayStatus = ext.payment_status;
    const method = paymentMethod || ext.payment_method || 'BANK_TRANSFER';

    if (proofBase64) {
      const { buffer, ext: fileExt } = validateImageUpload({
        fileData: proofBase64,
        fileType: proofMimeType || 'image/jpeg',
        fileName: proofFileName || 'ext_proof.jpg',
        maxSizeBytes: 5 * 1024 * 1024,
        label: 'Extension payment proof',
      });
      const dir = path.resolve(__dirname, '../../../uploads/payment_proofs');
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const fname = `ext_proof_${ext.id}_${Date.now()}.${fileExt}`;
      proofPath = path.join(dir, fname);
      fs.writeFileSync(proofPath, buffer);
      nextPayStatus = 'PROOF_UPLOADED';
    }

    if (verifyPayment) {
      if (!actorUser || !STAFF_VIEW_ROLES.includes((actorUser.role || '').toUpperCase())) {
        throw new ForbiddenError('Only authorized front-office/management staff may verify extension payments.');
      }
      if ((actorUser.role || '').toUpperCase() === 'OWNER') {
        throw new ForbiddenError('Owners have read-only oversight and cannot verify operational payments.');
      }
      nextPayStatus = 'VERIFIED';
    }

    const shouldConfirm = ext.guest_decision === 'ACCEPTED' && nextPayStatus === 'VERIFIED';

    await pool.withTransaction(async (conn) => {
      await conn.query(
        `UPDATE stay_extensions
         SET payment_method = ?,
             payment_status = ?,
             payment_proof_path = ?,
             payment_transaction_ref = COALESCE(?, payment_transaction_ref),
             payment_verified_by_id = CASE WHEN ? = 'VERIFIED' THEN ? ELSE payment_verified_by_id END,
             payment_verified_at = CASE WHEN ? = 'VERIFIED' THEN CURRENT_TIMESTAMP ELSE payment_verified_at END,
             status = CASE WHEN ? THEN 'CONFIRMED' ELSE status END,
             confirmed_at = CASE WHEN ? THEN CURRENT_TIMESTAMP ELSE confirmed_at END,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [
          method,
          nextPayStatus,
          proofPath,
          transactionRef || null,
          nextPayStatus,
          actorUser?.id || null,
          nextPayStatus,
          shouldConfirm,
          shouldConfirm,
          ext.id,
        ]
      );

      if (shouldConfirm) {
        // Update reservation checkout_date & nights ONLY after Manager Approval + Guest Acceptance + Verified Payment
        await conn.query(
          `UPDATE reservations
           SET check_out_date = ?,
               nights = nights + ?,
               total_amount = total_amount + ?,
               paid_amount = paid_amount + ?,
               updated_by = ?
           WHERE id = ?`,
          [
            ext.approved_check_out_date,
            ext.approved_nights || 1,
            ext.extension_total_amount,
            ext.extension_total_amount,
            actorUser?.id || null,
            ext.reservation_id,
          ]
        );
      }
    });

    await this.recordAudit(ext.id, {
      action: shouldConfirm ? 'PAYMENT_VERIFIED_AND_EXTENSION_CONFIRMED' : 'PAYMENT_UPDATED',
      actorRole: actorUser?.role || 'GUEST',
      actorUserId: actorUser?.id || null,
      actorName: actorUser?.name || ext.guest_name,
      details: { paymentMethod: method, paymentStatus: nextPayStatus, confirmed: shouldConfirm },
    });

    await AuditService.record({
      req,
      actorId: actorUser?.id || null,
      actorRole: actorUser?.role || 'GUEST',
      action: shouldConfirm ? 'STAY_EXTENSION_CONFIRMED' : 'STAY_EXTENSION_PAYMENT_UPDATED',
      entityType: 'stay_extension',
      entityId: ext.extension_reference,
    });

    return this.getById(ext.id);
  }

  /**
   * 5. Overdue Occupied Stays Monitoring
   */
  static async getOverdueOccupiedStays(user, { propertyId } = {}) {
    if (!STAFF_VIEW_ROLES.includes((user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Unauthorized.');
    }
    let sql = `
      SELECT r.id AS reservation_id, r.reservation_code, r.tenant_name, r.tenant_phone,
             r.property_id, r.apartment_id, r.check_in_date, r.check_out_date,
             r.assigned_staff_id, u_rec.name AS receptionist_name,
             p.name AS property_name, a.unit_number, a.unit_name,
             se.id AS latest_extension_id, se.extension_reference, se.status AS extension_status
      FROM reservations r
      JOIN properties p ON p.id = r.property_id
      JOIN apartments a ON a.id = r.apartment_id
      LEFT JOIN users u_rec ON u_rec.id = r.assigned_staff_id
      LEFT JOIN LATERAL (
        SELECT id, extension_reference, status
        FROM stay_extensions
        WHERE reservation_id = r.id
        ORDER BY created_at DESC
        LIMIT 1
      ) se ON TRUE
      WHERE r.status = 'CHECKED_IN'
        AND r.check_out_date <= CURRENT_DATE
    `;
    const params = [];
    const role = (user.role || '').toUpperCase();
    if (['MANAGER', 'OPERATIONS_MANAGER', 'RECEPTIONIST', 'STAFF'].includes(role)) {
      if (!user.propertyId) return [];
      sql += ' AND r.property_id = ?';
      params.push(user.propertyId);
    } else if (propertyId && propertyId !== 'all') {
      sql += ' AND r.property_id = ?';
      params.push(propertyId);
    }
    sql += ' ORDER BY r.check_out_date ASC';
    const rows = await pool.query(sql, params);

    return rows
      .filter((row) => isPastCheckoutDeadline(row.check_out_date) && row.extension_status !== 'CONFIRMED')
      .map((row) => {
        const deadlineMs = new Date(`${toIsoDate(row.check_out_date)}T11:00:00Z`).getTime();
        const hoursOverdue = Math.max(1, Math.round((Date.now() - deadlineMs) / (1000 * 60 * 60)));
        return { ...row, hours_overdue: hoursOverdue };
      });
  }

  /**
   * 6. Real Database Metrics for Management Reporting
   */
  static async getManagementMetrics(user, { propertyId } = {}) {
    if (!STAFF_VIEW_ROLES.includes((user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Unauthorized.');
    }
    const role = (user.role || '').toUpperCase();
    const scopedProp = ['MANAGER', 'OPERATIONS_MANAGER', 'RECEPTIONIST', 'STAFF'].includes(role)
      ? user.propertyId
      : propertyId && propertyId !== 'all'
      ? propertyId
      : null;

    const extWhere = scopedProp ? 'WHERE property_id = ?' : '';
    const extParams = scopedProp ? [scopedProp] : [];

    const [extAgg] = await pool.query(
      `SELECT
         COUNT(*) AS total_extensions,
         COUNT(*) FILTER (WHERE status = 'CONFIRMED') AS confirmed_extensions,
         COUNT(*) FILTER (WHERE status IN ('APPROVED_AWAITING_GUEST', 'GUEST_ACCEPTED_AWAITING_PAYMENT', 'CONFIRMED')) AS approved_extensions,
         COUNT(*) FILTER (WHERE status = 'REJECTED') AS rejected_extensions,
         COUNT(*) FILTER (WHERE status = 'PENDING_MANAGER_REVIEW') AS pending_extensions,
         COALESCE(SUM(extension_total_amount) FILTER (WHERE status = 'CONFIRMED'), 0) AS additional_extension_revenue
       FROM stay_extensions ${extWhere}`,
      extParams
    );

    const overdueList = await this.getOverdueOccupiedStays(user, { propertyId });

    const ciWhere = scopedProp ? 'WHERE property_id = ?' : '';
    const [ciAgg] = await pool.query(
      `SELECT
         COUNT(*) AS total_enquiries,
         COUNT(*) FILTER (WHERE UPPER(COALESCE(inquiry_category, inquiry_department)) = 'COMPLAINT') AS total_complaints,
         COUNT(*) FILTER (WHERE claimed_by_manager_id IS NULL AND status NOT IN ('RESOLVED', 'CLOSED')) AS unassigned_cases,
         COUNT(*) FILTER (WHERE status NOT IN ('RESOLVED', 'CLOSED')) AS unresolved_cases,
         AVG(EXTRACT(EPOCH FROM (first_response_at - submitted_at)) / 60.0) FILTER (WHERE first_response_at IS NOT NULL) AS avg_response_minutes,
         AVG(EXTRACT(EPOCH FROM (resolved_at - submitted_at)) / 60.0) FILTER (WHERE resolved_at IS NOT NULL) AS avg_resolution_minutes
       FROM contact_inquiries ${ciWhere}`,
      extParams
    );

    const casesByManager = await pool.query(
      `SELECT COALESCE(u.name, 'Unassigned') AS manager_name, COUNT(*) AS case_count
       FROM contact_inquiries ci
       LEFT JOIN users u ON u.id = COALESCE(ci.claimed_by_manager_id, ci.assigned_manager_id)
       ${scopedProp ? 'WHERE ci.property_id = ?' : ''}
       GROUP BY COALESCE(u.name, 'Unassigned')
       ORDER BY case_count DESC`,
      extParams
    );

    return {
      extensions: {
        total: Number(extAgg?.total_extensions || 0),
        approved: Number(extAgg?.approved_extensions || 0),
        confirmed: Number(extAgg?.confirmed_extensions || 0),
        rejected: Number(extAgg?.rejected_extensions || 0),
        pending: Number(extAgg?.pending_extensions || 0),
        overdueOccupied: overdueList.length,
        additionalRevenue: Number(extAgg?.additional_extension_revenue || 0),
      },
      enquiries: {
        total: Number(ciAgg?.total_enquiries || 0),
        complaints: Number(ciAgg?.total_complaints || 0),
        unassigned: Number(ciAgg?.unassigned_cases || 0),
        unresolved: Number(ciAgg?.unresolved_cases || 0),
        avgResponseMinutes: ciAgg?.avg_response_minutes ? Math.round(Number(ciAgg.avg_response_minutes)) : null,
        avgResolutionMinutes: ciAgg?.avg_resolution_minutes ? Math.round(Number(ciAgg.avg_resolution_minutes)) : null,
        casesByManager,
      },
    };
  }

  /**
   * 7. Official Extension PDF Generation (Authorized Staff / Guest)
   */
  static async generateExtensionPdfBuffer(extensionId, user = null) {
    const ext = await this.getById(extensionId, user);
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ size: 'A4', margin: 45 });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      doc.fontSize(18).fillColor('#0f172a').text('BFA APARTMENTS — STAY EXTENSION RECORD', { align: 'left' });
      doc.moveDown(0.3);
      doc.fontSize(10).fillColor('#475569').text(`Extension Reference: ${ext.extension_reference}   |   Original Reservation: ${ext.original_reservation_code}`);
      doc.text(`Status: ${ext.status}   |   Generated: ${new Date().toISOString()}`);
      doc.moveDown(0.8);

      doc.fontSize(12).fillColor('#0f172a').text('1. Guest & Accommodation Details');
      doc.fontSize(10).fillColor('#334155')
        .text(`Guest: ${ext.guest_name} (${ext.guest_email || 'N/A'} / ${ext.guest_phone || 'N/A'})`)
        .text(`Property: ${ext.property_name} (${ext.property_code})`)
        .text(`Apartment Unit: ${ext.unit_name} (#${ext.unit_number})`)
        .text(`Original Stay: ${toIsoDate(ext.original_check_in_date)} → ${toIsoDate(ext.original_check_out_date)}`)
        .text(`Requested Checkout: ${toIsoDate(ext.requested_check_out_date)} (${ext.requested_nights} night)`)
        .text(`Approved Checkout: ${ext.approved_check_out_date ? toIsoDate(ext.approved_check_out_date) : 'Pending'}`);
      doc.moveDown(0.7);

      doc.fontSize(12).fillColor('#0f172a').text('2. Pricing, Approval & Payment Verification');
      doc.fontSize(10).fillColor('#334155')
        .text(`Approved Nightly Rate: NGN ${Number(ext.approved_nightly_rate).toLocaleString()}`)
        .text(`Additional Charges: NGN ${Number(ext.additional_charges || 0).toLocaleString()}`)
        .text(`Extension Total: NGN ${Number(ext.extension_total_amount).toLocaleString()}`)
        .text(`Manager Decision: ${ext.reviewed_by_manager_id ? `${ext.manager_name || 'Manager'} (${ext.reviewed_by_manager_role})` : 'Pending'}`)
        .text(`Guest Quotation Decision: ${ext.guest_decision || 'Pending'}`)
        .text(`Payment Method & Status: ${ext.payment_method || 'N/A'} — ${ext.payment_status}`)
        .text(`Payment Verified By: ${ext.payment_verifier_name || 'Pending Verification'}`);
      doc.moveDown(0.7);

      doc.fontSize(12).fillColor('#0f172a').text('3. Audit Timeline');
      (ext.auditLogs || []).forEach((log) => {
        doc.fontSize(9).fillColor('#475569').text(
          `• ${new Date(log.created_at).toISOString()} — ${log.action} (${log.actor_role || 'SYSTEM'} / ${log.actor_name || 'System'})`
        );
      });

      doc.end();
    });
  }

  static async verifyGuestIdentity(ext, { accessCode, bookingReference, guestEmail, guestPhone }) {
    const cleanCode = String(accessCode || '').trim();
    if (cleanCode && ext.linked_inquiry_id) {
      const bcrypt = require('bcryptjs');
      const inqRows = await pool.query(
        'SELECT client_access_code_hash FROM contact_inquiries WHERE id = ? LIMIT 1',
        [ext.linked_inquiry_id]
      );
      if (inqRows[0]?.client_access_code_hash) {
        const ok = await bcrypt.compare(cleanCode, inqRows[0].client_access_code_hash);
        if (ok) return;
      }
    }

    // Without a valid inquiry access code, require bookingReference + email + phone together
    const cleanRes = String(bookingReference || '').trim().toUpperCase();
    const em = String(guestEmail || '').trim().toLowerCase();
    const ph = String(guestPhone || '').replace(/\D/g, '');
    const okRes = cleanRes && ext.original_reservation_code && cleanRes === String(ext.original_reservation_code).toUpperCase();
    const okEmail = em && ext.guest_email && em === String(ext.guest_email).toLowerCase();
    const okPhone = ph && ph.length >= 6 && ext.guest_phone && String(ext.guest_phone).replace(/\D/g, '').endsWith(ph.slice(-7));
    if (!(okRes && okEmail && okPhone)) {
      throw new ForbiddenError('Identity verification failed. Provide your Access Code or matching Booking Reference, Email, and Phone.');
    }
  }

  static async publicLookup(extensionReference, { accessCode, bookingReference, guestEmail, guestPhone }) {
    const rows = await pool.query(
      `SELECT se.*, p.name AS property_name, p.code AS property_code,
              a.unit_number, a.unit_name, a.unit_type
       FROM stay_extensions se
       JOIN properties p ON p.id = se.property_id
       JOIN apartments a ON a.id = se.apartment_id
       WHERE UPPER(se.extension_reference) = UPPER(?) LIMIT 1`,
      [String(extensionReference || '').trim()]
    );
    if (!rows || rows.length === 0) throw new NotFoundError('Extension request not found.');
    const ext = rows[0];
    await this.verifyGuestIdentity(ext, { accessCode, bookingReference, guestEmail, guestPhone });
    const { internal_notes, receptionist_notes, manager_notes, ...safeExt } = ext;
    return safeExt;
  }

  static async publicSubmitPaymentProof(extensionReference, { accessCode, bookingReference, guestEmail, guestPhone, paymentMethod, transactionRef, proofBase64, proofFileName, proofMimeType }, req = null) {
    const ext = await this.publicLookup(extensionReference, { accessCode, bookingReference, guestEmail, guestPhone });
    return this.processPaymentAndConfirm(
      ext.id,
      {
        paymentMethod: paymentMethod || 'BANK_TRANSFER',
        transactionRef,
        proofBase64,
        proofFileName,
        proofMimeType,
        verifyPayment: false,
      },
      null,
      req
    );
  }
}

module.exports = ExtensionsService;
