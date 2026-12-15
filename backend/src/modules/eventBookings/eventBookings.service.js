const crypto = require('crypto');
const pool = require('../../db/pool');
const PropertiesService = require('../properties/properties.service');
const { ValidationError, NotFoundError, ConflictError } = require('../../core/errors/apiError');

const activeStatuses = "('ENQUIRY', 'QUOTATION', 'PENDING_APPROVAL', 'CONFIRMED')";
const bookingCode = () => `EVT-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

class EventBookingsService {
  static async getPropertyBookingSettings(propertyId) {
    const rows = await pool.query('SELECT allow_combined_space_booking FROM properties WHERE id = ? LIMIT 1', [propertyId]);
    if (!rows[0]) throw new NotFoundError('The selected property was not found.');
    return { allowCombinedSpaceBooking: Boolean(rows[0].allow_combined_space_booking) };
  }

  static async assertSpace(propertyId, spaceId, user) {
    if (user) {
      await PropertiesService.validatePropertyScope(user, propertyId);
    } else {
      const properties = await pool.query("SELECT id FROM properties WHERE id = ? AND status IN ('ACTIVE', 'PUBLISHED') AND approval_status = 'PUBLISHED' AND (is_archived IS NULL OR is_archived = FALSE) LIMIT 1", [propertyId]);
      if (!properties[0]) throw new NotFoundError('This property is not available for public event booking.');
    }
    const rows = await pool.query('SELECT * FROM event_spaces WHERE id = ? AND property_id = ? LIMIT 1', [spaceId, propertyId]);
    if (!rows[0]) throw new NotFoundError('The selected event space does not belong to this property.');
    if (rows[0].status !== 'ACTIVE') throw new ConflictError('The selected event space is not available for booking.');
    return rows[0];
  }

  static async ensureAvailable(data, excludeId = null, connection = pool, spaceId = data.event_space_id) {
    const setupStart = data.setup_start_time || data.start_time;
    const cleanupEnd = data.cleanup_end_time || data.end_time;
    if (!data.event_date || !data.start_time || !data.end_time) throw new ValidationError('Event date, start time, and end time are required.');
    if (String(setupStart) >= String(cleanupEnd) || String(data.start_time) >= String(data.end_time)) throw new ValidationError('Event and setup/cleanup times must be in chronological order.');
    const params = [spaceId, data.event_date, cleanupEnd, setupStart];
    let sql = `SELECT id FROM event_bookings WHERE event_space_id = ? AND event_date = ? AND status IN ${activeStatuses}
      AND COALESCE(setup_start_time, start_time) < ? AND COALESCE(cleanup_end_time, end_time) > ?`;
    if (excludeId) { sql += ' AND id <> ?'; params.push(excludeId); }
    const result = await connection.query(sql, params);
    const rows = connection === pool ? result : result[0];
    if (rows.length) throw new ConflictError('The selected event space is already booked during the requested setup/event/cleanup window.');
  }

  static async list({ propertyId, eventSpaceId, fromDate, toDate, user }) {
    await PropertiesService.validatePropertyScope(user, propertyId);
    let sql = 'SELECT eb.*, es.name AS event_space_name, p.name AS property_name FROM event_bookings eb JOIN event_spaces es ON es.id = eb.event_space_id JOIN properties p ON p.id = eb.property_id WHERE eb.property_id = ?';
    const params = [propertyId];
    if (eventSpaceId) { sql += ' AND eb.event_space_id = ?'; params.push(eventSpaceId); }
    if (fromDate) { sql += ' AND eb.event_date >= ?'; params.push(fromDate); }
    if (toDate) { sql += ' AND eb.event_date <= ?'; params.push(toDate); }
    return pool.query(`${sql} ORDER BY eb.event_date ASC, eb.start_time ASC`, params);
  }

  static async create(data, user, req = null) {
    const spaceIds = [...new Set((Array.isArray(data.event_space_ids) ? data.event_space_ids : [data.event_space_id]).filter(Boolean).map((id) => Number(id)))];
    if (!data.property_id || !spaceIds.length || !data.customer_name || !data.event_name) throw new ValidationError('Property, event space, customer name, and event name are required.');
    const settings = await this.getPropertyBookingSettings(data.property_id);
    if (spaceIds.length > 1 && !settings.allowCombinedSpaceBooking) {
      throw new ConflictError('Combined event-space booking is disabled for this property.');
    }
    for (const spaceId of spaceIds) await this.assertSpace(data.property_id, spaceId, user);
    const quoted = Number(data.quoted_amount || 0);
    const deposit = Number(data.deposit_amount || 0);
    const groupCode = bookingCode();
    const baseParams = [data.property_id, data.customer_name.trim(), data.organisation_name || null, data.customer_email || null, data.customer_phone || null, data.event_name.trim(), data.event_category || null, data.expected_attendance || null, data.event_date, data.start_time, data.end_time, data.setup_start_time || null, data.cleanup_end_time || null, quoted, data.agreed_amount ?? null, deposit, Math.max(0, Number(data.agreed_amount ?? quoted) - deposit), data.special_requirements || null, data.notes || null, data.status || 'ENQUIRY', user?.id || null];
    const created = await pool.withTransaction(async (conn) => {
      const lockIds = [...spaceIds].sort((a, b) => a - b);
      const lockPlaceholders = lockIds.map(() => '?').join(', ');
      await conn.query(`SELECT id FROM event_spaces WHERE id IN (${lockPlaceholders}) FOR UPDATE`, lockIds);
      for (const spaceId of spaceIds) await this.ensureAvailable({ ...data, event_space_id: spaceId }, null, conn, spaceId);

      let groupId = null;
      if (spaceIds.length > 1) {
        const groupSql = pool.isPostgres()
          ? `INSERT INTO event_booking_groups (booking_code, property_id, customer_name, organisation_name, customer_email, customer_phone, event_name, event_category, expected_attendance, event_date, start_time, end_time, setup_start_time, cleanup_end_time, quoted_amount, agreed_amount, deposit_amount, outstanding_amount, special_requirements, notes, status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
          : `INSERT INTO event_booking_groups (booking_code, property_id, customer_name, organisation_name, customer_email, customer_phone, event_name, event_category, expected_attendance, event_date, start_time, end_time, setup_start_time, cleanup_end_time, quoted_amount, agreed_amount, deposit_amount, outstanding_amount, special_requirements, notes, status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
        const [groupResult] = await conn.query(groupSql, [groupCode, ...baseParams]);
        groupId = groupResult.insertId;
      }

      const ids = [];
      for (let index = 0; index < spaceIds.length; index += 1) {
        const childCode = spaceIds.length > 1 ? `${groupCode}-${index + 1}` : groupCode;
        const sql = pool.isPostgres()
          ? `INSERT INTO event_bookings (booking_code, booking_group_id, property_id, event_space_id, customer_name, organisation_name, customer_email, customer_phone, event_name, event_category, expected_attendance, event_date, start_time, end_time, setup_start_time, cleanup_end_time, quoted_amount, agreed_amount, deposit_amount, outstanding_amount, special_requirements, notes, status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
          : `INSERT INTO event_bookings (booking_code, booking_group_id, property_id, event_space_id, customer_name, organisation_name, customer_email, customer_phone, event_name, event_category, expected_attendance, event_date, start_time, end_time, setup_start_time, cleanup_end_time, quoted_amount, agreed_amount, deposit_amount, outstanding_amount, special_requirements, notes, status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
        const [result] = await conn.query(sql, [childCode, groupId, ...baseParams.slice(0, 1), spaceIds[index], ...baseParams.slice(1)]);
        ids.push(result.insertId);
      }
      return { bookingCode: groupCode, bookingGroupId: groupId, bookingIds: ids };
    });
    const rows = await pool.query('SELECT * FROM event_bookings WHERE id IN (?) ORDER BY id ASC', [created.bookingIds]);
    if (spaceIds.length === 1) return rows[0];
    return { ...created, bookings: rows };
  }
}

module.exports = EventBookingsService;
