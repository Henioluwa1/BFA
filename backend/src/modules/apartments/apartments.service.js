const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const ApartmentsRepository = require('./apartments.repository');
const PropertiesRepository = require('../properties/properties.repository');
const PropertiesService = require('../properties/properties.service');
const PropertySubmissionsService = require('../properties/propertySubmissions.service');
const AuditService = require('../../core/audit/audit.service');
const pool = require('../../db/pool');
const { ValidationError, ConflictError, NotFoundError, ForbiddenError } = require('../../core/errors/apiError');

const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_IMAGE_SIZE_BYTES = 10 * 1024 * 1024; // 10MB

const VALID_OPERATIONAL_STATUSES = [
  'AVAILABLE',
  'RESERVED',
  'OCCUPIED',
  'DIRTY',
  'CLEANING',
  'READY',
  'MAINTENANCE',
  'BLOCKED',
  'OUT_OF_SERVICE',
];

class ApartmentsService {
  /**
   * Validate user's property scope
   */
  static async validatePropertyScope(user, propertyId) {
    if (user) await PropertiesService.validatePropertyScope(user, propertyId);
  }

  /**
   * List apartments with filters & server-side pagination
   */
  static async listApartments(filters = {}) {
    return ApartmentsRepository.findAll(filters);
  }

  /**
   * Get unit by ID with property and reservation context
   */
  static async getApartmentById(id, user = null) {
    const unit = await ApartmentsRepository.findById(id);
    if (!unit) {
      throw new NotFoundError(`Apartment unit #${id} not found.`);
    }

    if (user) {
      await this.validatePropertyScope(user, unit.property_id);
    }

    const reservations = await ApartmentsRepository.getUnitReservations(id);
    return {
      ...unit,
      reservations,
    };
  }

  /**
   * Create new apartment unit
   */
  static async createApartment(data, user, req = null) {
    if (!['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'].includes(String(user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Only an Admin, Manager, or Operations Manager may add units or facilities.');
    }
    const rawNumber = data.unit_number || data.apartment_code;
    if (!data.property_id || !rawNumber || !data.unit_name) {
      throw new ValidationError('Property ID, unit number / code, and unit/facility name are required.');
    }

    await this.validatePropertyScope(user, data.property_id);

    // Verify property exists
    const property = await PropertiesRepository.findById(data.property_id);
    if (!property) {
      throw new NotFoundError(`Property #${data.property_id} does not exist.`);
    }
    await PropertiesService.assertPropertyNotUnderReview(data.property_id);
    if (
      String(user?.role || '').toUpperCase() === 'OPERATIONS_MANAGER' &&
      !(['ACTIVE', 'PUBLISHED'].includes(property.status) && property.approval_status === 'PUBLISHED')
    ) {
      throw new ForbiddenError('Only the responsible Manager may add units during property onboarding.');
    }

    // Verify unit number or manual Apartment ID unique within this property
    const aptCode = String(data.apartment_code || rawNumber).trim();
    const existing = await ApartmentsRepository.findByPropertyAndApartmentCode(
      data.property_id,
      aptCode
    );
    if (existing) {
      throw new ConflictError(
        `Apartment ID / Unit '${aptCode}' already exists in ${property.name}.`
      );
    }

    const classification = String(data.unit_classification || 'RESIDENTIAL_APARTMENT').trim().toUpperCase();
    const isEventFacility = ['MAIN_EVENT_CENTRE', 'CONFERENCE_HALL', 'EVENT_FACILITY', 'MEETING_FACILITY'].includes(classification);

    const newId = await ApartmentsRepository.create({
      ...data,
      unit_classification: classification,
      configurations: Array.isArray(data.configurations) ? JSON.stringify(data.configurations) : (data.configurations || '[]'),
      bedroom_count: isEventFacility ? 0 : (data.bedroom_count ?? 1),
      bathroom_count: isEventFacility ? 0 : (data.bathroom_count ?? 1),
      unit_number: String(data.unit_number || aptCode).trim(),
      apartment_code: aptCode,
      description: data.description ? String(data.description).trim() : null,
      entered_rate_per_night: data.entered_rate_per_night ?? data.rate_per_night ?? (isEventFacility ? 0 : 150000),
      approved_rate_per_night: null,
      pricing_status: 'PENDING_APPROVAL',
      approval_status: 'PENDING_OWNER_APPROVAL',
      is_active: 0,
      created_by: user?.id || null,
    });

    // Save dynamic apartment amenities if provided
    if (data.apartment_amenities && Array.isArray(data.apartment_amenities)) {
      await this.saveApartmentAmenities(newId, data.apartment_amenities, user, req);
    } else if (data.amenities && Array.isArray(data.amenities) && data.amenities.length > 0 && typeof data.amenities[0] === 'object') {
      await this.saveApartmentAmenities(newId, data.amenities, user, req);
    }

    const created = await ApartmentsRepository.findById(newId);

    await AuditService.record({
      req,
      actorId: user?.id,
      actorEmail: user?.email,
      actorRole: user?.role,
      action: 'UNIT_CREATED',
      entityType: 'unit',
      entityId: String(newId),
      newValues: {
        id: newId,
        unitNumber: created.unit_number,
        apartmentCode: created.apartment_code,
        unitName: created.unit_name,
        propertyId: created.property_id,
        unitType: created.unit_type,
        ratePerNight: created.rate_per_night,
        approvalStatus: 'PENDING_OWNER_APPROVAL',
      },
    });

    if (user?.id) {
      await PropertySubmissionsService.createSubmission({
        propertyId: created.property_id,
        apartmentId: newId,
        entityType: 'APARTMENT',
        submissionType: 'NEW_APARTMENT',
        contentSnapshot: created,
        user,
        req,
      });
    }

    return created;
  }

  /**
   * Upload apartment-level photographs (including Main Apartment Photograph)
   */
  static async uploadApartmentMedia(apartmentId, mediaItems, user, req = null) {
    if (!['MANAGER', 'OPERATIONS_MANAGER'].includes(String(user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Only assigned operational users may upload apartment media.');
    }
    const unit = await ApartmentsRepository.findById(apartmentId);
    if (!unit) {
      throw new NotFoundError(`Apartment unit #${apartmentId} not found.`);
    }
    await this.validatePropertyScope(user, unit.property_id);

    const items = Array.isArray(mediaItems) ? mediaItems : [mediaItems];
    if (items.length === 0) {
      throw new ValidationError('At least one media item must be provided.');
    }

    const uploadDir = path.resolve(__dirname, '../../../uploads/apartments');
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }

    const createdAssets = [];
    const defaultPublished = 0;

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
        throw new ValidationError(`Item #${i + 1} exceeds 10MB size limit.`);
      }

      // Magic byte validation
      const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
      const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
      const isWebp = buffer.slice(0, 4).toString() === 'RIFF' && buffer.slice(8, 12).toString() === 'WEBP';

      if (!isJpeg && !isPng && !isWebp) {
        throw new ValidationError(`Item #${i + 1} file signature does not match valid JPEG, PNG, or WebP image content.`);
      }

      const ext = isPng ? 'png' : isWebp ? 'webp' : 'jpg';
      const cleanFileName = `apt_${apartmentId}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`;
      const filePath = path.join(uploadDir, cleanFileName);
      fs.writeFileSync(filePath, buffer);

      const isPrimary = item.isPrimary || item.is_cover || (items.length === 1 && !createdAssets.length) ? 1 : 0;
      if (isPrimary) {
        await pool.query(
          "UPDATE media_assets SET is_primary = FALSE WHERE entity_type = 'APARTMENT' AND entity_id = ?",
          [apartmentId]
        );
      }

      const sql = `
        INSERT INTO media_assets 
          (entity_type, entity_id, category, file_path, file_name, file_url, file_data, mime_type, file_size_bytes, 
           caption, display_order, is_primary, is_published, uploaded_by)
        VALUES 
          ('APARTMENT', ?, 'INTERIOR', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;
      const fileUrl = `/uploads/apartments/${cleanFileName}`;
      const caption = (item.caption || `${unit.unit_name} Main Photo`).trim();
      const displayOrder = item.display_order !== undefined ? parseInt(item.display_order, 10) : i;

      const result = await pool.query(sql, [
        apartmentId,
        filePath,
        cleanFileName,
        fileUrl,
        buffer,
        mimeType,
        buffer.length,
        caption,
        displayOrder,
        isPrimary,
        defaultPublished,
        user?.id || null,
      ]);

      const persistentUrl = `/api/v1/public/media/${result.insertId}`;
      await pool.query('UPDATE media_assets SET file_url = ? WHERE id = ?', [persistentUrl, result.insertId]);
      const inserted = await pool.query(
        'SELECT id, entity_type, entity_id, category, file_path, file_name, file_url, mime_type, file_size_bytes, caption, display_order, is_primary, is_representative, is_published, submission_id, uploaded_by, created_at, updated_at FROM media_assets WHERE id = ?',
        [result.insertId]
      );
      createdAssets.push(inserted[0]);
    }

    if (!isPublisher) {
      await PropertiesService.invalidatePropertyApproval(unit.property_id, 'Apartment media updated');
    }
    return createdAssets;
  }

  /**
   * Save dynamic apartment amenities (Unlimited amenities allowed)
   */
  static async saveApartmentAmenities(apartmentId, amenitiesList, user, req = null) {
    if (!['MANAGER', 'OPERATIONS_MANAGER'].includes(String(user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Only assigned operational users may manage apartment amenities.');
    }
    const unit = await ApartmentsRepository.findById(apartmentId);
    if (!unit) {
      throw new NotFoundError(`Apartment unit #${apartmentId} not found.`);
    }
    await this.validatePropertyScope(user, unit.property_id);

    if (!Array.isArray(amenitiesList)) {
      throw new ValidationError('Apartment amenities must be an array.');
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
              const cleanFileName = `amenity_apt_${apartmentId}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`;
              const filePath = path.join(uploadDir, cleanFileName);
              fs.writeFileSync(filePath, buffer);
              photoUrl = `/uploads/amenities/${cleanFileName}`;

              const res = await pool.query(
                `INSERT INTO media_assets 
                  (entity_type, entity_id, category, file_path, file_name, file_url, mime_type, file_size_bytes, caption, display_order, is_published, uploaded_by)
                 VALUES ('APARTMENT_AMENITY', ?, 'AMENITY', ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
                [apartmentId, filePath, cleanFileName, photoUrl, mimeType, buffer.length, item.name, i, user?.id || null]
              );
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

    const saved = await ApartmentsRepository.saveApartmentAmenities(apartmentId, processedList);
    // Also synchronize legacy JSONB amenities
    await pool.query('UPDATE apartments SET amenities = ? WHERE id = ?', [
      JSON.stringify(processedList.map((a) => a.name)),
      apartmentId,
    ]);

    await PropertiesService.invalidatePropertyApproval(unit.property_id, 'Apartment amenities modified');
    return saved;
  }

  static async getApartmentAmenities(apartmentId) {
    return ApartmentsRepository.getApartmentAmenities(apartmentId);
  }

  static async getApartmentMedia(apartmentId) {
    return pool.query(
      "SELECT id, entity_type, entity_id, category, file_path, file_name, file_url, mime_type, file_size_bytes, caption, display_order, is_primary, is_representative, is_published, submission_id, uploaded_by, created_at, updated_at FROM media_assets WHERE entity_type = 'APARTMENT' AND entity_id = ? ORDER BY is_primary DESC, display_order ASC, id ASC",
      [apartmentId]
    );
  }

  static async setCoverImage(apartmentId, mediaId, user) {
    const unit = await ApartmentsRepository.findById(apartmentId);
    if (!unit) throw new NotFoundError(`Apartment unit #${apartmentId} not found.`);
    await this.validatePropertyScope(user, unit.property_id);
    if (!['MANAGER', 'OPERATIONS_MANAGER'].includes(String(user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Only assigned operational users may change apartment media.');
    }

    const media = await pool.query(
      "SELECT id FROM media_assets WHERE id = ? AND entity_type = 'APARTMENT' AND entity_id = ?",
      [mediaId, apartmentId]
    );
    if (media.length === 0) throw new NotFoundError(`Media asset #${mediaId} not found on Apartment #${apartmentId}.`);

    await pool.query("UPDATE media_assets SET is_primary = 0 WHERE entity_type = 'APARTMENT' AND entity_id = ?", [apartmentId]);
    await pool.query('UPDATE media_assets SET is_primary = 1 WHERE id = ?', [mediaId]);
    return { message: 'Apartment cover image updated.' };
  }

  static async reorderMedia(apartmentId, orderedIds, user) {
    const unit = await ApartmentsRepository.findById(apartmentId);
    if (!unit) throw new NotFoundError(`Apartment unit #${apartmentId} not found.`);
    await this.validatePropertyScope(user, unit.property_id);
    if (!['MANAGER', 'OPERATIONS_MANAGER'].includes(String(user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Only assigned operational users may change apartment media.');
    }
    if (!Array.isArray(orderedIds)) throw new ValidationError('orderedIds must be an array.');

    for (let i = 0; i < orderedIds.length; i++) {
      await pool.query(
        "UPDATE media_assets SET display_order = ? WHERE id = ? AND entity_type = 'APARTMENT' AND entity_id = ?",
        [i, parseInt(orderedIds[i], 10), apartmentId]
      );
    }
    return { message: 'Apartment media order updated.' };
  }

  static async publishMedia(apartmentId, mediaId, isPublished, user) {
    const unit = await ApartmentsRepository.findById(apartmentId);
    if (!unit) throw new NotFoundError(`Apartment unit #${apartmentId} not found.`);
    await this.validatePropertyScope(user, unit.property_id);
    if (isPublished) throw new ForbiddenError('Apartment media can only be published with its approved submission.');
    if (!['ADMIN', 'OWNER'].includes(String(user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Only authorized reviewers may unpublish apartment media.');
    }
    await pool.query(
      "UPDATE media_assets SET is_published = ? WHERE id = ? AND entity_type = 'APARTMENT' AND entity_id = ?",
      [isPublished ? 1 : 0, mediaId, apartmentId]
    );
    return { message: isPublished ? 'Apartment image published.' : 'Apartment image unpublished.' };
  }

  static async deleteMedia(apartmentId, mediaId, user) {
    const unit = await ApartmentsRepository.findById(apartmentId);
    if (!unit) throw new NotFoundError(`Apartment unit #${apartmentId} not found.`);
    await this.validatePropertyScope(user, unit.property_id);
    if (!['MANAGER', 'OPERATIONS_MANAGER'].includes(String(user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Only assigned operational users may remove apartment media.');
    }

    const rows = await pool.query(
      "SELECT id, file_path FROM media_assets WHERE id = ? AND entity_type = 'APARTMENT' AND entity_id = ?",
      [mediaId, apartmentId]
    );
    if (rows.length === 0) throw new NotFoundError(`Media asset #${mediaId} not found.`);

    await pool.query('DELETE FROM media_assets WHERE id = ?', [mediaId]);
    if (rows[0].file_path && fs.existsSync(rows[0].file_path)) {
      try { fs.unlinkSync(rows[0].file_path); } catch {}
    }
    return { message: 'Apartment image deleted.' };
  }

  /**
   * Update apartment unit
   */
  static async updateApartment(id, data, user, req = null) {
    if (!['MANAGER', 'OPERATIONS_MANAGER'].includes(String(user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Only an assigned Manager or Operations Manager may update apartment information.');
    }
    const unit = await ApartmentsRepository.findById(id);
    if (!unit) {
      throw new NotFoundError(`Apartment unit #${id} not found.`);
    }

    await this.validatePropertyScope(user, unit.property_id);

    if (data.property_id && data.property_id !== unit.property_id) {
      await this.validatePropertyScope(user, data.property_id);
    }

    // If unit number or property changed, verify uniqueness
    const targetPropertyId = data.property_id || unit.property_id;
    const targetUnitNumber = data.unit_number || unit.unit_number;
    if (
      String(targetPropertyId) !== String(unit.property_id) ||
      String(targetUnitNumber) !== String(unit.unit_number)
    ) {
      const conflict = await ApartmentsRepository.findByPropertyAndUnitNumber(
        targetPropertyId,
        targetUnitNumber
      );
      if (conflict && String(conflict.id) !== String(id)) {
        throw new ConflictError(
          `Unit number '${targetUnitNumber}' already exists in Property #${targetPropertyId}.`
        );
      }
    }

    // Block direct publication if not approved by both Owner & Operations Manager
    if ((data.is_active === true || data.is_active === 1) && !['APPROVED', 'PUBLISHED'].includes(unit.approval_status)) {
      throw new ForbiddenError('Cannot publish apartment before both Owner and Operations Manager approvals are recorded.');
    }

    const materialFields = [
      'unit_name', 'unit_type', 'description', 'rate_per_night', 'entered_rate_per_night',
      'rate_type', 'price_effective_date', 'amenities', 'technical_specs',
      'bedroom_count', 'bathroom_count', 'capacity',
    ];
    const hasMaterialChange = materialFields.some((f) => {
      if (data[f] === undefined) return false;
      if (f === 'rate_per_night' || f === 'entered_rate_per_night') {
        return Number(data[f]) !== Number(unit.approved_rate_per_night ?? unit.rate_per_night);
      }
      return JSON.stringify(data[f]) !== JSON.stringify(unit[f]);
    });

    const wasApprovedOrPublished = ['APPROVED', 'PUBLISHED'].includes(unit.approval_status) || unit.is_active === 1 || unit.is_active === true;

    if (wasApprovedOrPublished && hasMaterialChange && user?.id) {
      const priceChanged =
        (data.entered_rate_per_night !== undefined && Number(data.entered_rate_per_night) !== Number(unit.approved_rate_per_night ?? unit.rate_per_night)) ||
        (data.rate_per_night !== undefined && Number(data.rate_per_night) !== Number(unit.approved_rate_per_night ?? unit.rate_per_night));

      const nextEnteredRate = data.entered_rate_per_night ?? data.rate_per_night ?? unit.entered_rate_per_night ?? unit.rate_per_night;
      const snapshotToPreserve = unit.approved_snapshot || {
        unit_name: unit.unit_name,
        unit_type: unit.unit_type,
        description: unit.description,
        rate_per_night: unit.approved_rate_per_night ?? unit.rate_per_night,
        bedroom_count: unit.bedroom_count,
        bathroom_count: unit.bathroom_count,
        capacity: unit.capacity,
        amenities: unit.amenities,
        technical_specs: unit.technical_specs,
      };

      // Keep approved_rate_per_night & rate_per_night at last approved price until reapproved
      await ApartmentsRepository.update(id, {
        approved_snapshot: snapshotToPreserve,
        entered_rate_per_night: nextEnteredRate,
        rate_type: data.rate_type || unit.rate_type || 'PER_NIGHT',
        price_effective_date: data.price_effective_date || unit.price_effective_date || null,
        pricing_status: priceChanged ? 'PENDING_APPROVAL' : (unit.pricing_status || 'APPROVED'),
        approval_status: 'PENDING_OWNER_APPROVAL',
        updated_by: user.id,
      });

      await PropertySubmissionsService.createSubmission({
        propertyId: unit.property_id,
        apartmentId: id,
        entityType: 'APARTMENT',
        submissionType: priceChanged ? 'PRICE_UPDATE' : 'CONTENT_UPDATE',
        contentSnapshot: { ...unit, ...data, entered_rate_per_night: nextEnteredRate },
        user,
        req,
      });

      return ApartmentsRepository.findById(id);
    }

    await ApartmentsRepository.update(id, {
      ...data,
      updated_by: user?.id || null,
    });

    const updated = await ApartmentsRepository.findById(id);

    await AuditService.record({
      req,
      actorId: user?.id,
      actorEmail: user?.email,
      actorRole: user?.role,
      action: 'UNIT_UPDATED',
      entityType: 'unit',
      entityId: String(id),
      oldValues: { unitName: unit.unit_name, unitNumber: unit.unit_number, rate: unit.rate_per_night },
      newValues: { unitName: updated.unit_name, unitNumber: updated.unit_number, rate: updated.rate_per_night },
    });

    return updated;
  }

  /**
   * Update operational status of apartment unit
   */
  static async updateApartmentStatus(id, status, user, req = null) {
    const unit = await ApartmentsRepository.findById(id);
    if (!unit) {
      throw new NotFoundError(`Apartment unit #${id} not found.`);
    }

    await this.validatePropertyScope(user, unit.property_id);

    const normalizedStatus = String(status).toUpperCase();
    if (!VALID_OPERATIONAL_STATUSES.includes(normalizedStatus)) {
      throw new ValidationError(
        `Invalid unit status '${status}'. Must be one of: ${VALID_OPERATIONAL_STATUSES.join(', ')}`
      );
    }

    if (normalizedStatus === 'AVAILABLE') {
      // 1. Check if blocking maintenance requests exist
      const maintRows = await pool.query(
        "SELECT COUNT(*) as count FROM maintenance_requests WHERE apartment_id = ? AND status IN ('OPEN', 'IN_PROGRESS') AND blocking_unit = 1",
        [id]
      );
      if (parseInt(maintRows[0]?.count || 0, 10) > 0) {
        throw new ConflictError('Cannot set status to AVAILABLE: Unit has active blocking maintenance work orders.');
      }

      // 2. Check if active reservation occupies unit today
      const todayStr = new Date().toISOString().slice(0, 10);
      const activeRes = await pool.query(
        `SELECT id, reservation_code FROM reservations 
         WHERE apartment_id = ? 
           AND status IN ('CONFIRMED', 'CHECKED_IN') 
           AND check_in_date <= ? AND check_out_date > ? 
         LIMIT 1`,
        [id, todayStr, todayStr]
      );
      if (activeRes.length > 0) {
        throw new ConflictError(`Cannot set status to AVAILABLE: Unit is occupied by active reservation #${activeRes[0].reservation_code}.`);
      }

      // 3. Check if active blocked period covers today
      const activeBlock = await pool.query(
        `SELECT id, reason FROM blocked_periods 
         WHERE apartment_id = ? 
           AND start_date <= ? AND end_date >= ? 
         LIMIT 1`,
        [id, todayStr, todayStr]
      );
      if (activeBlock.length > 0) {
        throw new ConflictError(`Cannot set status to AVAILABLE: Unit is blocked (${activeBlock[0].reason}).`);
      }

      // 4. Operational state progression: cannot skip from MAINTENANCE, DIRTY, or CLEANING directly to AVAILABLE/READY
      if (['MAINTENANCE', 'DIRTY', 'CLEANING'].includes(unit.status)) {
        if (unit.housekeeping_status !== 'INSPECTED_READY' || unit.maintenance_status !== 'OPERATIONAL') {
          throw new ConflictError(`Unit in '${unit.status}' state cannot become ${normalizedStatus}: housekeeping_status is '${unit.housekeeping_status}' and maintenance_status is '${unit.maintenance_status}'.`);
        }
      }

      // 5. Check for active incomplete housekeeping tasks or blocking maintenance requests
      const activeHk = await pool.query(
        `SELECT id, task_code, status FROM housekeeping_tasks
         WHERE apartment_id = ? AND status NOT IN ('COMPLETED', 'CANCELLED') LIMIT 1`,
        [id]
      );
      if (activeHk && activeHk.length > 0) {
        throw new ConflictError(`Cannot mark unit ${normalizedStatus}: Housekeeping task #${activeHk[0].task_code} is still ${activeHk[0].status}.`);
      }

      const activeMaint = await pool.query(
        `SELECT id, issue_code FROM maintenance_requests
         WHERE apartment_id = ? AND status IN ('OPEN', 'IN_PROGRESS') AND (blocking_unit = 1 OR priority = 'CRITICAL') LIMIT 1`,
        [id]
      );
      if (activeMaint && activeMaint.length > 0) {
        throw new ConflictError(`Cannot mark unit ${normalizedStatus}: Blocking maintenance work order #${activeMaint[0].issue_code} is still open.`);
      }
    }

    await ApartmentsRepository.updateStatus(id, normalizedStatus, user?.id || null);
    const updated = await ApartmentsRepository.findById(id);

    await AuditService.record({
      req,
      actorId: user?.id,
      actorEmail: user?.email,
      actorRole: user?.role,
      action: 'UNIT_STATUS_UPDATED',
      entityType: 'unit',
      entityId: String(id),
      oldValues: { status: unit.status },
      newValues: { status: updated.status },
    });

    return updated;
  }

  /**
   * Check unit availability for requested check-in date
   */
  static async checkAvailability(id, checkInDate) {
    if (!checkInDate) {
      throw new ValidationError('checkInDate is required in YYYY-MM-DD format.');
    }
    return ApartmentsRepository.checkAvailability(id, checkInDate);
  }

  /**
   * Add operational blocked period for unit
   */
  static async addBlockedPeriod(id, { startDate, endDate, reason }, user, req = null) {
    if (!startDate || !endDate || !reason) {
      throw new ValidationError('startDate, endDate, and reason are required.');
    }

    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    if (!dateRegex.test(startDate) || !dateRegex.test(endDate)) {
      throw new ValidationError('Dates must be in YYYY-MM-DD format.');
    }

    if (startDate > endDate) {
      throw new ValidationError('startDate cannot be after endDate.');
    }

    const trimmedReason = String(reason).trim();
    if (trimmedReason.length < 3) {
      throw new ValidationError('Reason must be at least 3 characters.');
    }

    const unit = await ApartmentsRepository.findById(id);
    if (!unit) {
      throw new NotFoundError(`Apartment unit #${id} not found.`);
    }

    await this.validatePropertyScope(user, unit.property_id);

    // Check for conflicting active reservations
    const conflictingReservations = await pool.query(
      `SELECT id, reservation_code, check_in_date, check_out_date, status
       FROM reservations
       WHERE apartment_id = ?
         AND status IN ('CONFIRMED', 'CHECKED_IN', 'PENDING')
         AND check_in_date <= ? AND check_out_date > ?`,
      [id, endDate, startDate]
    );

    if (conflictingReservations.length > 0) {
      const conflict = conflictingReservations[0];
      throw new ConflictError(
        `Cannot block unit: active reservation #${conflict.reservation_code} exists from ${conflict.check_in_date} to ${conflict.check_out_date}.`
      );
    }

    // Check for existing overlapping blocked periods
    const overlappingBlocks = await pool.query(
      `SELECT id, start_date, end_date, reason
       FROM blocked_periods
       WHERE apartment_id = ?
         AND start_date <= ? AND end_date >= ?`,
      [id, endDate, startDate]
    );

    if (overlappingBlocks.length > 0) {
      const block = overlappingBlocks[0];
      throw new ConflictError(
        `A blocked period already overlaps with requested dates (${block.start_date} to ${block.end_date}: ${block.reason}).`
      );
    }

    const insertId = await ApartmentsRepository.addBlockedPeriod({
      propertyId: unit.property_id,
      apartmentId: unit.id,
      startDate,
      endDate,
      reason: trimmedReason,
      blockedById: user?.id || null,
    });

    await AuditService.record({
      req,
      actorId: user?.id,
      actorEmail: user?.email,
      actorRole: user?.role,
      action: 'BLOCKED_PERIOD_CREATED',
      entityType: 'unit',
      entityId: String(id),
      newValues: {
        id: insertId,
        propertyId: unit.property_id,
        apartmentId: unit.id,
        unitNumber: unit.unit_number,
        startDate,
        endDate,
        reason: trimmedReason,
      },
    });

    return {
      id: insertId,
      property_id: unit.property_id,
      apartment_id: unit.id,
      start_date: startDate,
      end_date: endDate,
      reason: trimmedReason,
      blocked_by_id: user?.id || null,
    };
  }

  /**
   * Get all blocked periods for unit
   */
  static async getBlockedPeriods(id, user = null) {
    const unit = await ApartmentsRepository.findById(id);
    if (!unit) {
      throw new NotFoundError(`Apartment unit #${id} not found.`);
    }

    if (user) {
      await this.validatePropertyScope(user, unit.property_id);
    }

    return ApartmentsRepository.getBlockedPeriods(id);
  }

  /**
   * Delete blocked period
   */
  static async deleteBlockedPeriod(id, blockId, user, req = null) {
    const unit = await ApartmentsRepository.findById(id);
    if (!unit) {
      throw new NotFoundError(`Apartment unit #${id} not found.`);
    }

      await this.validatePropertyScope(user, unit.property_id);

    const block = await ApartmentsRepository.findBlockedPeriodById(blockId);
    if (!block || String(block.apartment_id) !== String(id)) {
      throw new NotFoundError(`Blocked period #${blockId} not found on unit #${id}.`);
    }

    await ApartmentsRepository.deleteBlockedPeriod(blockId);

    await AuditService.record({
      req,
      actorId: user?.id,
      actorEmail: user?.email,
      actorRole: user?.role,
      action: 'BLOCKED_PERIOD_DELETED',
      entityType: 'unit',
      entityId: String(id),
      oldValues: {
        id: block.id,
        apartmentId: block.apartment_id,
        startDate: block.start_date,
        endDate: block.end_date,
        reason: block.reason,
      },
    });

    return { success: true, message: 'Blocked period removed successfully.' };
  }

  /**
   * Archive or safely delete an apartment.
   * - Checks for active/upcoming reservations (blocks if any exist).
   * - Checks historical reservations/maintenance/inspections.
   * - If no historical records exist and mode === 'delete', physically deletes the unit & its media/amenities.
   * - Otherwise soft-archives: sets is_active = FALSE and status = OUT_OF_SERVICE, preserving all history.
   */
  static async archiveApartment(id, user, req = null, { mode = 'archive' } = {}) {
    const ARCHIVE_ROLES = ['ADMIN', 'OWNER', 'SUPER_ADMIN'];
    if (!ARCHIVE_ROLES.includes((user?.role || '').toUpperCase())) {
      throw new ForbiddenError('Only Admins and Owners may archive or delete apartment units.');
    }

    const unit = await ApartmentsRepository.findById(id);
    if (!unit) {
      throw new NotFoundError(`Apartment unit #${id} not found.`);
    }

    await this.validatePropertyScope(user, unit.property_id);

    // Check active/upcoming reservations
    const activeRes = await pool.query(
      `SELECT COUNT(*) AS cnt FROM reservations
       WHERE apartment_id = ?
         AND status IN ('CONFIRMED','CHECKED_IN','PENDING','PENDING_REVIEW','CLAIMED','AWAITING_ASSIGNMENT')
         AND check_in_date >= CURRENT_DATE`,
      [id]
    );
    const activeCount = parseInt(activeRes[0]?.cnt || 0, 10);
    if (activeCount > 0) {
      throw new ConflictError(
        `Cannot archive or delete Apartment #${id} (${unit.unit_name}). There are ${activeCount} active or upcoming reservation(s). Relocate or cancel them first.`
      );
    }

    // Check historical reservations & operational dependencies
    const histRes = await pool.query(
      'SELECT COUNT(*) AS cnt FROM reservations WHERE apartment_id = ?',
      [id]
    );
    const histCount = parseInt(histRes[0]?.cnt || 0, 10);

    if (mode === 'delete' && histCount === 0) {
      // Safe physical deletion when zero reservations depend on this unit
      await pool.query("DELETE FROM media_assets WHERE entity_type = 'APARTMENT' AND entity_id = ?", [id]);
      await pool.query('DELETE FROM apartment_amenities WHERE apartment_id = ?', [id]).catch(() => {});
      await pool.query('DELETE FROM apartment_blocked_periods WHERE apartment_id = ?', [id]).catch(() => {});
      await pool.query('DELETE FROM apartments WHERE id = ?', [id]);

      await AuditService.record({
        req,
        actorId: user?.id,
        actorEmail: user?.email,
        actorRole: user?.role,
        action: 'APARTMENT_DELETED',
        entityType: 'unit',
        entityId: String(id),
        oldValues: { unit_number: unit.unit_number, unit_name: unit.unit_name, property_id: unit.property_id },
        newValues: null,
      });

      return {
        success: true,
        action: 'DELETED',
        message: `Apartment unit ${unit.unit_name} had no dependent reservations and was permanently deleted.`,
      };
    }

    // Soft-archive: deactivate from public, set status OUT_OF_SERVICE
    await pool.query(
      `UPDATE apartments SET is_active = FALSE, status = 'OUT_OF_SERVICE', updated_by = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [user?.id || null, id]
    );

    await AuditService.record({
      req,
      actorId: user?.id,
      actorEmail: user?.email,
      actorRole: user?.role,
      action: 'APARTMENT_ARCHIVED',
      entityType: 'unit',
      entityId: String(id),
      oldValues: { status: unit.status, is_active: unit.is_active },
      newValues: { status: 'OUT_OF_SERVICE', is_active: false },
    });

    return {
      success: true,
      action: 'ARCHIVED',
      message: histCount > 0
        ? `Apartment unit ${unit.unit_name} has ${histCount} historical reservation(s), so it was safely archived instead of deleted.`
        : `Apartment unit ${unit.unit_name} has been archived and removed from public availability.`,
    };
  }

  static async updateApartmentReadiness(id, { housekeepingStatus, maintenanceStatus, notes }, user, req = null) {
    const unit = await ApartmentsRepository.findById(id);
    if (!unit) {
      throw new NotFoundError(`Apartment unit #${id} not found.`);
    }

    await this.validatePropertyScope(user, unit.property_id);

    const validHousekeeping = ['DIRTY', 'CLEANING_IN_PROGRESS', 'CLEANED', 'INSPECTED_READY'];
    const validMaintenance = ['OPERATIONAL', 'INSPECTION_REQUIRED', 'UNDER_REPAIR', 'OUT_OF_ORDER'];

    if (housekeepingStatus && !validHousekeeping.includes(String(housekeepingStatus).toUpperCase())) {
      throw new ValidationError(`Invalid housekeeping status '${housekeepingStatus}'. Must be one of: ${validHousekeeping.join(', ')}`);
    }

    if (maintenanceStatus && !validMaintenance.includes(String(maintenanceStatus).toUpperCase())) {
      throw new ValidationError(`Invalid maintenance status '${maintenanceStatus}'. Must be one of: ${validMaintenance.join(', ')}`);
    }

    const normHk = housekeepingStatus ? String(housekeepingStatus).toUpperCase() : null;
    const normMaint = maintenanceStatus ? String(maintenanceStatus).toUpperCase() : null;
    const actorRole = String(user?.role || '').toUpperCase();

    if (normHk === 'INSPECTED_READY') {
      if (['STAFF', 'RECEPTIONIST'].includes(actorRole)) {
        throw new ForbiddenError('Access denied: Attendants and receptionists cannot approve final INSPECTED_READY status.');
      }
      const effectiveMaint = normMaint || unit.maintenance_status;
      if (effectiveMaint !== 'OPERATIONAL') {
        throw new ConflictError(`Cannot approve INSPECTED_READY while unit maintenance_status is '${effectiveMaint}'.`);
      }
      const openMaint = await pool.query(
        `SELECT id, issue_code FROM maintenance_requests
         WHERE apartment_id = ? AND status IN ('OPEN', 'IN_PROGRESS') AND (blocking_unit = 1 OR priority = 'CRITICAL') LIMIT 1`,
        [id]
      );
      if (openMaint && openMaint.length > 0) {
        throw new ConflictError(`Cannot approve INSPECTED_READY: Blocking maintenance work order #${openMaint[0].issue_code} is unresolved.`);
      }
      const openHk = await pool.query(
        `SELECT id, task_code, status FROM housekeeping_tasks
         WHERE apartment_id = ? AND status NOT IN ('COMPLETED', 'CANCELLED') LIMIT 1`,
        [id]
      );
      if (openHk && openHk.length > 0) {
        throw new ConflictError(`Cannot approve INSPECTED_READY: Active housekeeping task #${openHk[0].task_code} (${openHk[0].status}) must be completed through inspection.`);
      }
    }

    await ApartmentsRepository.updateReadiness(id, { housekeepingStatus: normHk, maintenanceStatus: normMaint }, user?.id || null);
    const updated = await ApartmentsRepository.findById(id);

    await AuditService.record({
      req,
      actorId: user?.id,
      actorEmail: user?.email,
      actorRole: user?.role,
      action: 'APARTMENT_READINESS_UPDATED',
      entityType: 'unit',
      entityId: String(id),
      oldValues: {
        housekeeping_status: unit.housekeeping_status,
        maintenance_status: unit.maintenance_status,
      },
      newValues: {
        housekeeping_status: updated.housekeeping_status,
        maintenance_status: updated.maintenance_status,
        notes: notes || null,
      },
    });

    return updated;
  }
}

module.exports = ApartmentsService;
