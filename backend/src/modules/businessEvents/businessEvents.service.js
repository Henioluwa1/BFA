const pool = require('../../db/pool');
const logger = require('../../utils/logger');

const MAX_ATTEMPTS = 12;
const MAX_BACKOFF_MS = 15 * 60 * 1000;

class BusinessEventsService {
  static async enqueue(conn, event) {
    if (!conn?.query) throw new TypeError('A transaction connection is required to enqueue a business event.');
    const payload = JSON.stringify(event.payload || {});
    try {
      const [result] = await conn.query(
        `INSERT INTO business_events
          (event_key, event_type, owner_module, entity_type, entity_id, property_id, actor_user_id, payload)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          event.eventKey,
          event.eventType,
          event.ownerModule,
          event.entityType,
          String(event.entityId),
          event.propertyId || null,
          event.actorUserId || null,
          payload,
        ]
      );
      return result.insertId;
    } catch (err) {
      if (err.code !== 'ER_DUP_ENTRY' && err.code !== '23505') throw err;
      const [rows] = await conn.query('SELECT id FROM business_events WHERE event_key = ? LIMIT 1', [event.eventKey]);
      return rows[0]?.id || null;
    }
  }

  static async claimBatch(limit = 20) {
    const staleLockBefore = new Date(Date.now() - 5 * 60 * 1000);
    return pool.withTransaction(async (conn) => {
      const [rows] = await conn.query(
        `SELECT * FROM business_events
         WHERE ((status IN ('PENDING', 'RETRY') AND available_at <= CURRENT_TIMESTAMP)
           OR (status = 'PROCESSING' AND locked_at < ?))
         ORDER BY id ASC LIMIT ? FOR UPDATE SKIP LOCKED`,
        [staleLockBefore, Math.min(100, Math.max(1, Number(limit) || 20))]
      );
      for (const row of rows) {
        await conn.query(
          `UPDATE business_events SET status = 'PROCESSING', attempt_count = attempt_count + 1,
             locked_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
          [row.id]
        );
        row.attempt_count = Number(row.attempt_count || 0) + 1;
      }
      return rows;
    });
  }

  static async deliver(event) {
    if (['properties', 'apartments'].includes(event.owner_module) && event.entity_type === 'property_submission') {
      const PropertySubmissionsService = require('../properties/propertySubmissions.service');
      return PropertySubmissionsService.deliverBusinessEvent(event);
    }
    if (event.owner_module === 'reservations' && event.entity_type === 'reservation') {
      const ReservationsService = require('../reservations/reservations.service');
      return ReservationsService.deliverBusinessEvent(event);
    }
    throw new Error(`No business-event consumer registered for ${event.owner_module}:${event.event_type}.`);
  }

  static async processPending({ limit = 20 } = {}) {
    const events = await this.claimBatch(limit);
    const results = [];
    for (const event of events) {
      const startedAt = new Date();
      try {
        if (typeof event.payload === 'string') event.payload = JSON.parse(event.payload || '{}');
        await this.deliver(event);
        await pool.withTransaction(async (conn) => {
          await conn.query(
            `UPDATE business_events SET status = 'DELIVERED', delivered_at = CURRENT_TIMESTAMP,
               locked_at = NULL, last_error = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'PROCESSING'`,
            [event.id]
          );
          await conn.query(
            `INSERT INTO business_event_attempts (business_event_id, attempt_number, status, started_at)
             VALUES (?, ?, 'DELIVERED', ?)`,
            [event.id, event.attempt_count, startedAt]
          );
        });
        results.push({ id: event.id, status: 'DELIVERED' });
      } catch (err) {
        const dead = Number(event.attempt_count) >= MAX_ATTEMPTS;
        const backoffMs = Math.min(MAX_BACKOFF_MS, 1000 * (2 ** Math.min(Number(event.attempt_count) - 1, 10)));
        const availableAt = new Date(Date.now() + backoffMs);
        await pool.withTransaction(async (conn) => {
          await conn.query(
            `UPDATE business_events SET status = ?, available_at = ?, locked_at = NULL,
               last_error = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'PROCESSING'`,
            [dead ? 'DEAD' : 'RETRY', availableAt, String(err.message || err).slice(0, 2000), event.id]
          );
          await conn.query(
            `INSERT INTO business_event_attempts (business_event_id, attempt_number, status, error_message, started_at)
             VALUES (?, ?, ?, ?, ?)`,
            [event.id, event.attempt_count, dead ? 'DEAD' : 'RETRY', String(err.message || err).slice(0, 2000), startedAt]
          );
        });
        logger.error(`Business event ${event.event_key} delivery failed`, { error: err.message, attempt: event.attempt_count });
        results.push({ id: event.id, status: dead ? 'DEAD' : 'RETRY' });
      }
    }
    return results;
  }

  static startScheduler() {
    if (this.interval) return;
    this.interval = setInterval(() => {
      this.processPending().catch((err) => logger.error('Business-event dispatcher failed', { error: err.message }));
    }, 5000);
    this.interval.unref?.();
    this.processPending().catch((err) => logger.error('Initial business-event drain failed', { error: err.message }));
  }

  static stopScheduler() {
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
  }
}

module.exports = BusinessEventsService;
