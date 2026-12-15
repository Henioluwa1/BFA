const pool = require('../../db/pool');

class PropertiesRepository {
  static withPrimaryPhotoPreview(row, allowPreview = false) {
    if (!row) return row;
    const { primary_photo_data: photoData, primary_photo_mime: photoMime, ...safeRow } = row;
    if (!allowPreview || !photoData) return safeRow;
    const buffer = Buffer.isBuffer(photoData) ? photoData : Buffer.from(photoData);
    return {
      ...safeRow,
      primary_photo_preview_url: `data:${photoMime || 'image/jpeg'};base64,${buffer.toString('base64')}`,
    };
  }

  /**
   * Find all properties with real-time unit & reservation statistics
   */
  static async findAll({ search, status, user } = {}) {
    let sql = `
      SELECT p.*,
             (SELECT m.file_url FROM media_assets m WHERE m.entity_type = 'PROPERTY' AND m.entity_id = p.id ORDER BY m.is_primary DESC, m.display_order ASC, m.id ASC LIMIT 1) as primary_photo_url,
             (SELECT m.file_data FROM media_assets m WHERE m.entity_type = 'PROPERTY' AND m.entity_id = p.id ORDER BY m.is_primary DESC, m.display_order ASC, m.id ASC LIMIT 1) as primary_photo_data,
             (SELECT m.mime_type FROM media_assets m WHERE m.entity_type = 'PROPERTY' AND m.entity_id = p.id ORDER BY m.is_primary DESC, m.display_order ASC, m.id ASC LIMIT 1) as primary_photo_mime,
             (SELECT COUNT(*) FROM event_spaces es WHERE es.property_id = p.id AND es.status = 'ACTIVE') as event_space_count,
             COUNT(DISTINCT a.id) as total_units,
             COUNT(DISTINCT a.id) as unit_count,
             COUNT(DISTINCT CASE WHEN a.status = 'AVAILABLE' AND a.is_active = TRUE THEN a.id END) as available_units,
             COUNT(DISTINCT CASE WHEN a.status = 'OCCUPIED' THEN a.id END) as occupied_units,
             COUNT(DISTINCT CASE WHEN a.status IN ('MAINTENANCE', 'DIRTY', 'OUT_OF_SERVICE', 'BLOCKED') THEN a.id END) as maintenance_units,
             COUNT(DISTINCT CASE WHEN a.approval_status IN ('PENDING_OWNER_APPROVAL', 'PENDING_OPERATIONS_APPROVAL', 'PENDING_APPROVAL') THEN a.id END) as pending_approval_units,
             COUNT(DISTINCT CASE WHEN a.approval_status IN ('APPROVED', 'PUBLISHED') AND a.is_active = TRUE THEN a.id END) as published_units,
             COUNT(DISTINCT CASE WHEN r.status IN ('CONFIRMED', 'CHECKED_IN', 'PENDING', 'PENDING_REVIEW', 'CLAIMED', 'AWAITING_ASSIGNMENT') AND r.check_in_date >= CURRENT_DATE THEN r.id END) as active_reservations
      FROM properties p
      LEFT JOIN apartments a ON a.property_id = p.id
      LEFT JOIN reservations r ON r.property_id = p.id
      WHERE 1=1
    `;
    const params = [];

    // ADMIN and SUPER_ADMIN have portfolio visibility. Other roles see only
    // explicit assignments (plus a Manager's own onboarding records).
    const role = String(user?.role || '').toUpperCase();
    if (user && !['ADMIN', 'SUPER_ADMIN', 'OWNER'].includes(role) && !(role === 'MANAGER' && !user.propertyId)) {
      if (!user.id) {
        sql += ' AND 1 = 0';
      } else {
        sql += ` AND (
          p.id = (SELECT u.property_id FROM users u WHERE u.id = ?)
          OR EXISTS (SELECT 1 FROM user_property_assignments upa WHERE upa.user_id = ? AND upa.property_id = p.id)
          ${role === 'MANAGER' ? 'OR p.created_by = ?' : ''}
        )`;
        params.push(user.id, user.id);
        if (role === 'MANAGER') params.push(user.id);
      }
    }

    if (status && status !== 'ALL') {
      sql += ' AND p.status = ?';
      params.push(status);
    }

    if (search && search.trim()) {
      sql += ' AND (p.name LIKE ? OR p.code LIKE ? OR p.city LIKE ? OR p.address LIKE ?)';
      const term = `%${search.trim()}%`;
      params.push(term, term, term, term);
    }

    sql += ' GROUP BY p.id ORDER BY p.id ASC;';
    const rows = await pool.query(sql, params);
    const allowPreview = Boolean(user && ['SUPER_ADMIN', 'ADMIN', 'OWNER', 'OPERATIONS_MANAGER', 'MANAGER', 'RECEPTIONIST', 'STAFF'].includes(String(user.role || '').toUpperCase()));
    return rows.map((row) => this.withPrimaryPhotoPreview(row, allowPreview));
  }

  /**
   * Find property by ID with aggregated real-time statistics
   */
  static async findById(id) {
    const sql = `
      SELECT p.*,
             (SELECT m.file_url FROM media_assets m WHERE m.entity_type = 'PROPERTY' AND m.entity_id = p.id ORDER BY m.is_primary DESC, m.display_order ASC, m.id ASC LIMIT 1) as primary_photo_url,
             (SELECT m.file_data FROM media_assets m WHERE m.entity_type = 'PROPERTY' AND m.entity_id = p.id ORDER BY m.is_primary DESC, m.display_order ASC, m.id ASC LIMIT 1) as primary_photo_data,
             (SELECT m.mime_type FROM media_assets m WHERE m.entity_type = 'PROPERTY' AND m.entity_id = p.id ORDER BY m.is_primary DESC, m.display_order ASC, m.id ASC LIMIT 1) as primary_photo_mime,
             (SELECT COUNT(*) FROM event_spaces es WHERE es.property_id = p.id AND es.status = 'ACTIVE') as event_space_count,
             COUNT(DISTINCT a.id) as total_units,
             COUNT(DISTINCT a.id) as unit_count,
             COUNT(DISTINCT CASE WHEN a.status = 'AVAILABLE' AND a.is_active = TRUE THEN a.id END) as available_units,
             COUNT(DISTINCT CASE WHEN a.status = 'OCCUPIED' THEN a.id END) as occupied_units,
             COUNT(DISTINCT CASE WHEN a.status IN ('MAINTENANCE', 'DIRTY', 'OUT_OF_SERVICE', 'BLOCKED') THEN a.id END) as maintenance_units,
             COUNT(DISTINCT CASE WHEN a.approval_status IN ('PENDING_OWNER_APPROVAL', 'PENDING_OPERATIONS_APPROVAL', 'PENDING_APPROVAL') THEN a.id END) as pending_approval_units,
             COUNT(DISTINCT CASE WHEN a.approval_status IN ('APPROVED', 'PUBLISHED') AND a.is_active = TRUE THEN a.id END) as published_units,
             COUNT(DISTINCT CASE WHEN r.status IN ('CONFIRMED', 'CHECKED_IN', 'PENDING', 'PENDING_REVIEW', 'CLAIMED', 'AWAITING_ASSIGNMENT') AND r.check_in_date >= CURRENT_DATE THEN r.id END) as active_reservations
      FROM properties p
      LEFT JOIN apartments a ON a.property_id = p.id
      LEFT JOIN reservations r ON r.property_id = p.id
      WHERE p.id = ?
      GROUP BY p.id;
    `;
    const rows = await pool.query(sql, [id]);
    return this.withPrimaryPhotoPreview(rows[0] || null);
  }

  /**
   * Find property by unique code
   */
  static async findByCode(code) {
    const rows = await pool.query('SELECT * FROM properties WHERE code = ?', [code]);
    return rows[0] || null;
  }

  /**
   * Create a new property
   */
  static async create(data, transactionConn = null) {
      const sql = `
      INSERT INTO properties (
        name, code, address, city, state, country, description, property_type, allow_combined_space_booking,
        contact_phone, contact_email, status, approval_status, operational_status,
        check_in_time, check_out_time, amenities, technical_specs, notes, environment_description, category,
        location, district, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    const params = [
      data.name.trim(),
      data.code.trim().toUpperCase(),
      data.address.trim(),
      data.city || 'Akure',
      data.state || 'Ondo State',
      data.country || 'Nigeria',
      data.description || null,
      data.property_type || (data.category === 'EVENT_CENTRE' ? 'EVENT_VENUE' : 'ACCOMMODATION'),
      data.allow_combined_space_booking ? 1 : 0,
      data.contact_phone || null,
      data.contact_email || null,
      data.status || 'PENDING_APPROVAL',
      data.approval_status || 'PENDING_OWNER_APPROVAL',
      data.operational_status || 'OPERATIONAL',
      data.check_in_time || '14:00',
      data.check_out_time || '11:00',
      data.amenities ? (typeof data.amenities === 'string' ? data.amenities : JSON.stringify(data.amenities)) : null,
      data.technical_specs ? (typeof data.technical_specs === 'string' ? data.technical_specs : JSON.stringify(data.technical_specs)) : '{}',
      data.notes || null,
      data.environment_description || null,
      data.category || 'RESIDENTIAL',
      data.location || null,
      data.district || null,
      data.created_by || null,
    ];

    const result = transactionConn
      ? (await transactionConn.query(sql, params))[0]
      : await pool.query(sql, params);
    return result.insertId;
  }

  /**
   * Update property
   */
  static async update(id, data) {
    const fields = [];
    const params = [];

    const allowed = [
      'name', 'address', 'city', 'state', 'country', 'description',
      'property_type', 'allow_combined_space_booking',
      'contact_phone', 'contact_email', 'status', 'approval_status', 'approved_snapshot', 'operational_status',
      'check_in_time', 'check_out_time', 'amenities', 'technical_specs', 'notes', 'is_archived',
      'environment_description', 'category', 'location', 'district',
      'published_at', 'published_by_id',
      'admin_approved_at', 'admin_approved_by_id', 'owner_approved_at', 'owner_approved_by_id',
      'rejection_reason', 'updated_by'
    ];

    for (const key of allowed) {
      if (data[key] !== undefined) {
        fields.push(`${key} = ?`);
        if ((key === 'amenities' || key === 'technical_specs' || key === 'approved_snapshot') && data[key] !== null) {
          params.push(typeof data[key] === 'string' ? data[key] : JSON.stringify(data[key]));
        } else {
          params.push(data[key]);
        }
      }
    }

    if (fields.length === 0) return false;

    params.push(id);
    const sql = `UPDATE properties SET ${fields.join(', ')} WHERE id = ?`;
    await pool.query(sql, params);
    return true;
  }

  /**
   * Get dynamic building amenities for a property
   */
  static async getPropertyAmenities(propertyId) {
    const sql = `
      SELECT id, property_id, name, description, photo_url, media_asset_id, display_order, created_at, updated_at
      FROM property_amenities
      WHERE property_id = ?
      ORDER BY display_order ASC, id ASC
    `;
    return pool.query(sql, [propertyId]);
  }

  /**
   * Save dynamic building amenities for a property (replaces existing list)
   */
  static async savePropertyAmenities(propertyId, amenitiesList = [], transactionConn = null) {
    const query = async (sql, params = []) => transactionConn
      ? (await transactionConn.query(sql, params))[0]
      : pool.query(sql, params);
    await query('DELETE FROM property_amenities WHERE property_id = ?', [propertyId]);
    if (!Array.isArray(amenitiesList) || amenitiesList.length === 0) {
      return [];
    }

    const inserted = [];
    for (let i = 0; i < amenitiesList.length; i++) {
      const a = amenitiesList[i];
      if (!a.name || !String(a.name).trim()) continue;

      const sql = `
        INSERT INTO property_amenities 
          (property_id, name, description, photo_url, media_asset_id, display_order)
        VALUES (?, ?, ?, ?, ?, ?)
      `;
      const res = await query(sql, [
        propertyId,
        String(a.name).trim(),
        a.description ? String(a.description).trim() : null,
        a.photo_url || a.photoUrl || null,
        a.media_asset_id || a.mediaAssetId || null,
        a.display_order !== undefined ? parseInt(a.display_order, 10) : i,
      ]);
      inserted.push({
        id: res.insertId,
        property_id: propertyId,
        name: String(a.name).trim(),
        description: a.description || null,
        photo_url: a.photo_url || a.photoUrl || null,
        display_order: i,
      });
    }
    return inserted;
  }

  /**
   * Get active upcoming reservations count for a property
   */
  static async getActiveReservationsCount(propertyId) {
    const [row] = await pool.query(
      `SELECT COUNT(*) as cnt 
       FROM reservations 
       WHERE property_id = ? 
         AND check_in_date >= CURRENT_DATE() 
         AND status IN ('CONFIRMED', 'CHECKED_IN', 'PENDING', 'PENDING_REVIEW', 'CLAIMED', 'AWAITING_ASSIGNMENT')`,
      [propertyId]
    );
    return parseInt(row?.cnt || 0, 10);
  }

  /**
   * Get all units belonging to a property
   */
  static async getApartmentsByPropertyId(propertyId) {
    const sql = `
      SELECT a.*, p.name as property_name, p.code as property_code
      FROM apartments a
      JOIN properties p ON p.id = a.property_id
      WHERE a.property_id = ?
      ORDER BY a.unit_number ASC;
    `;
    return pool.query(sql, [propertyId]);
  }
}

module.exports = PropertiesRepository;
