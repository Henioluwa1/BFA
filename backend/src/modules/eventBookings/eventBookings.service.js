const crypto = require('crypto');
const pool = require('../../db/pool');
const PropertiesService = require('../properties/properties.service');
const { ValidationError, NotFoundError, ConflictError } = require('../../core/errors/apiError');

const activeStatuses = "('ENQUIRY', 'QUOTATION', 'PENDING_APPROVAL', 'CONFIRMED')";
const bookingCode = () => `EVT-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

class EventBookingsService {
  static async assertSpace(propertyId, spaceId, user) {
    await PropertiesService.validatePropertyScope(user, propertyId);
    const rows = await pool.query('SELECT * FROM event_spaces WHERE id = ? AND property_id = ? LIMIT 1', [spaceId, propertyId]);
    if (!rows[0]) throw new NotFoundError('The selected event space does not belong to this property.');
    if (rows[0].status !== 'ACTIVE') throw new ConflictError('The selected event space is not available for booking.');
    return rows[0];
  }

  static async ensureAvailable(data, excludeId = null) {
    const setupStart = data.setup_start_time || data.start_time;
    const cleanupEnd = data.cleanup_end_time || data.end_time;
    if (!data.event_date || !data.start_time || !data.end_time) throw new ValidationError('Event date, start time, and end time are required.');
    if (String(setupStart) >= String(cleanupEnd) || String(data.start_time) >= String(data.end_time)) throw new ValidationError('Event and setup/cleanup times must be in chronological order.');
    const params = [data.event_space_id, data.event_date, cleanupEnd, setupStart];
    let sql = `SELECT id FROM event_bookings WHERE event_space_id = ? AND event_date = ? AND status IN ${activeStatuses}
      AND COALESCE(setup_start_time, start_time) < ? AND COALESCE(cleanup_end_time, end_time) > ?`;
    if (excludeId) { sql += ' AND id <> ?'; params.push(excludeId); }
    const rows = await pool.query(sql, params);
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
    if (!data.property_id || !data.event_space_id || !data.customer_name || !data.event_name) throw new ValidationError('Property, event space, customer name, and event name are required.');
    await this.assertSpace(data.property_id, data.event_space_id, user);
    await this.ensureAvailable(data);
    const quoted = Number(data.quoted_amount || 0);
    const deposit = Number(data.deposit_amount || 0);
    const sql = pool.isPostgres()
      ? `INSERT INTO event_bookings (booking_code, property_id, event_space_id, customer_name, organisation_name, customer_email, customer_phone, event_name, event_category, expected_attendance, event_date, start_time, end_time, setup_start_time, cleanup_end_time, quoted_amount, agreed_amount, deposit_amount, outstanding_amount, special_requirements, notes, status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
      : `INSERT INTO event_bookings (booking_code, property_id, event_space_id, customer_name, organisation_name, customer_email, customer_phone, event_name, event_category, expected_attendance, event_date, start_time, end_time, setup_start_time, cleanup_end_time, quoted_amount, agreed_amount, deposit_amount, outstanding_amount, special_requirements, notes, status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
    const result = await pool.query(sql, [
      bookingCode(), data.property_id, data.event_space_id, data.customer_name.trim(), data.organisation_name || null, data.customer_email || null, data.customer_phone || null,
      data.event_name.trim(), data.event_category || null, data.expected_attendance || null, data.event_date, data.start_time, data.end_time,
      data.setup_start_time || null, data.cleanup_end_time || null, quoted, data.agreed_amount ?? null, deposit, Math.max(0, Number(data.agreed_amount ?? quoted) - deposit), data.special_requirements || null, data.notes || null, data.status || 'ENQUIRY', user?.id || null,
    ]);
    const id = result.insertId;
    const rows = await pool.query('SELECT * FROM event_bookings WHERE id = ?', [id]);
    return rows[0];
  }
}

module.exports = EventBookingsService;
