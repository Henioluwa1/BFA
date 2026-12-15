const pool = require('../../db/pool');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const PropertiesService = require('../properties/properties.service');
const { ValidationError, NotFoundError, ConflictError } = require('../../core/errors/apiError');

const jsonValue = (value) => (value == null ? null : (typeof value === 'string' ? value : JSON.stringify(value)));
const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024;

class EventSpacesService {
  static async list(propertyId, user) {
    await PropertiesService.validatePropertyScope(user, propertyId);
    return pool.query(
      `SELECT * FROM event_spaces WHERE property_id = ? ORDER BY name ASC, id ASC`, [propertyId]
    );
  }

  static async get(id, user) {
    const rows = await pool.query('SELECT * FROM event_spaces WHERE id = ? LIMIT 1', [id]);
    const space = rows[0];
    if (!space) throw new NotFoundError(`Event space #${id} was not found.`);
    await PropertiesService.validatePropertyScope(user, space.property_id);
    return space;
  }

  static async create(propertyId, data, user, req = null) {
    await PropertiesService.validatePropertyScope(user, propertyId);
    if (!data.space_code || !data.name) throw new ValidationError('Event space code and name are required.');
    const capacity = Number(data.capacity);
    if (!Number.isInteger(capacity) || capacity < 1) throw new ValidationError('Event space capacity must be at least 1.');
    const existing = await pool.query('SELECT id FROM event_spaces WHERE property_id = ? AND space_code = ? LIMIT 1', [propertyId, String(data.space_code).trim().toUpperCase()]);
    if (existing.length) throw new ConflictError(`Event space code '${data.space_code}' already exists for this property.`);
    const sql = pool.isPostgres()
      ? `INSERT INTO event_spaces (property_id, space_code, name, description, capacity, environment, layouts, facilities, event_categories, hourly_rate, half_day_rate, full_day_rate, minimum_booking_hours, operating_hours, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
      : `INSERT INTO event_spaces (property_id, space_code, name, description, capacity, environment, layouts, facilities, event_categories, hourly_rate, half_day_rate, full_day_rate, minimum_booking_hours, operating_hours, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
    const result = await pool.query(sql, [
      propertyId, String(data.space_code).trim().toUpperCase(), String(data.name).trim(), data.description || null,
      capacity, data.environment || 'INDOOR', jsonValue(data.layouts), jsonValue(data.facilities), jsonValue(data.event_categories),
      Number(data.hourly_rate || 0), Number(data.half_day_rate || 0), Number(data.full_day_rate || 0), Number(data.minimum_booking_hours || 1), jsonValue(data.operating_hours), user?.id || null,
    ]);
    return this.get(result.insertId, user);
  }

  static async update(id, data, user) {
    const current = await this.get(id, user);
    const fields = ['space_code', 'name', 'description', 'capacity', 'environment', 'layouts', 'facilities', 'event_categories', 'hourly_rate', 'half_day_rate', 'full_day_rate', 'minimum_booking_hours', 'operating_hours', 'status'];
    const values = [];
    const assignments = [];
    for (const field of fields) {
      if (data[field] === undefined) continue;
      assignments.push(`${field} = ?`);
      values.push(['layouts', 'facilities', 'event_categories', 'operating_hours'].includes(field) ? jsonValue(data[field]) : data[field]);
    }
    if (!assignments.length) return current;
    values.push(user?.id || null, id);
    assignments.push('updated_by = ?');
    await pool.query(`UPDATE event_spaces SET ${assignments.join(', ')} WHERE id = ?`, values);
    return this.get(id, user);
  }

  static async uploadMedia(id, mediaItems, user) {
    await this.get(id, user);
    if (!['MANAGER', 'OPERATIONS_MANAGER'].includes(String(user?.role || '').toUpperCase())) {
      throw new ValidationError('Only an assigned operational user may upload event-space media.');
    }
    const items = Array.isArray(mediaItems) ? mediaItems : [mediaItems];
    if (!items.length) throw new ValidationError('At least one media item must be provided.');
    const uploadDir = path.resolve(__dirname, '../../../uploads/properties');
    if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
    const written = [];
    const created = [];
    try {
      await pool.withTransaction(async (conn) => {
        const txQuery = async (sql, params = []) => { const [result] = await conn.query(sql, params); return result; };
        for (let i = 0; i < items.length; i += 1) {
          const item = items[i] || {};
          if (!item.fileData) throw new ValidationError(`Item #${i + 1}: fileData (base64) is required.`);
          let mimeType = item.fileType || 'image/jpeg';
          let base64 = String(item.fileData);
          const match = base64.match(/^data:([^;]+);base64,(.*)$/);
          if (match) { mimeType = match[1].toLowerCase(); base64 = match[2]; }
          if (!ALLOWED_MIME_TYPES.includes(mimeType)) throw new ValidationError(`Item #${i + 1}: unsupported image type.`);
          const buffer = Buffer.from(base64, 'base64');
          if (buffer.length > MAX_IMAGE_SIZE_BYTES) throw new ValidationError(`Item #${i + 1} exceeds the 5MB size limit.`);
          const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
          const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
          const isWebp = buffer.slice(0, 4).toString() === 'RIFF' && buffer.slice(8, 12).toString() === 'WEBP';
          if (!isJpeg && !isPng && !isWebp) throw new ValidationError(`Item #${i + 1}: invalid image content.`);
          const ext = isPng ? 'png' : isWebp ? 'webp' : 'jpg';
          const fileName = `event_space_${id}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`;
          const filePath = path.join(uploadDir, fileName);
          fs.writeFileSync(filePath, buffer); written.push(filePath);
          const inserted = await txQuery(`INSERT INTO media_assets
            (entity_type, entity_id, event_space_id, category, file_path, file_name, file_url, file_data, mime_type, file_size_bytes, caption, display_order, is_primary, is_published, uploaded_by)
            VALUES ('EVENT_SPACE', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
            id, id, item.category || 'FACILITIES', filePath, fileName, `/uploads/properties/${fileName}`,
            buffer, mimeType, buffer.length, item.caption || null, item.display_order ?? i, item.isPrimary ? 1 : 0, 0, user?.id || null,
          ]);
          const mediaId = inserted.insertId;
          await txQuery('UPDATE media_assets SET file_url = ? WHERE id = ?', [`/api/v1/public/media/${mediaId}`, mediaId]);
          created.push({ id: mediaId, event_space_id: id, file_name: fileName });
        }
      });
    } catch (error) {
      written.forEach((filePath) => { try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch (_) {} });
      throw error;
    }
    return created;
  }

  static async getMedia(id, user) {
    await this.get(id, user);
    return pool.query(`SELECT id, entity_type, entity_id, event_space_id, category, file_name, file_url, mime_type,
      file_size_bytes, caption, display_order, is_primary, is_published, uploaded_by, created_at, updated_at
      FROM media_assets WHERE entity_type = 'EVENT_SPACE' AND event_space_id = ? ORDER BY is_primary DESC, display_order ASC, id ASC`, [id]);
  }
}

module.exports = EventSpacesService;
