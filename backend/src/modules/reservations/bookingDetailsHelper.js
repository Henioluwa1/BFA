const { ValidationError } = require('../../core/errors/apiError');

/**
 * Shared sanitization, validation, and normalization for Client Booking Details.
 * Preserves exact client-submitted values, multi-select preferences, conditional fields,
 * rejects guest counts exceeding apartment capacity, and distinguishes answered vs unanswered optional fields.
 */

function cleanText(val, maxLen = 500) {
  if (val === undefined || val === null) return null;
  const trimmed = String(val).trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

function cleanArray(val, maxItems = 20, maxItemLen = 100) {
  if (!Array.isArray(val)) return [];
  const seen = new Set();
  const out = [];
  for (const item of val) {
    const cleaned = cleanText(item, maxItemLen);
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
      if (out.length >= maxItems) break;
    }
  }
  return out;
}

/**
 * Sanitize & structure incoming client booking payload from public/portal forms.
 */
function sanitizeBookingDetails(body = {}, unitCapacity = null) {
  const rawGuests = body.guestsCount ?? body.guests_count ?? body.bookingDetails?.guestsCount;
  let guestsCount = null;
  if (rawGuests !== undefined && rawGuests !== null && rawGuests !== '') {
    const parsed = Number(rawGuests);
    if (!Number.isInteger(parsed) || parsed < 1) {
      throw new ValidationError('Number of guests must be a whole number of at least 1.');
    }
    if (unitCapacity && parsed > Number(unitCapacity)) {
      throw new ValidationError(
        `Requested number of guests (${parsed}) exceeds this apartment's maximum permitted capacity of ${unitCapacity} guest(s).`
      );
    }
    guestsCount = parsed;
  }

  const estimatedArrivalTime = cleanText(
    body.estimatedArrivalTime ?? body.estimated_arrival_time ?? body.bookingDetails?.estimatedArrivalTime,
    120
  );
  const stayPurpose = cleanText(
    body.stayPurpose ?? body.stay_purpose ?? body.bookingDetails?.stayPurpose,
    80
  );
  const preferences = cleanArray(
    body.preferences ?? body.bookingDetails?.preferences,
    15,
    100
  );
  const additionalGuestNames = cleanArray(
    Array.isArray(body.additionalGuestNames)
      ? body.additionalGuestNames
      : typeof body.additionalGuestNames === 'string'
      ? body.additionalGuestNames.split(',')
      : body.bookingDetails?.additionalGuestNames,
    10,
    120
  );
  const vehiclePlate = cleanText(
    body.vehiclePlate ?? body.vehicle_plate ?? body.bookingDetails?.vehiclePlate,
    40
  );
  const emergencyContactName = cleanText(
    body.emergencyContactName ?? body.emergency_contact_name ?? body.bookingDetails?.emergencyContactName,
    150
  );
  const emergencyContactPhone = cleanText(
    body.emergencyContactPhone ?? body.emergency_contact_phone ?? body.bookingDetails?.emergencyContactPhone,
    60
  );
  const specialRequests = cleanText(
    body.specialRequests ?? body.special_requests ?? body.bookingDetails?.specialRequests,
    2000
  );

  const structured = {
    guestsCount,
    additionalGuestNames: additionalGuestNames.length > 0 ? additionalGuestNames : null,
    estimatedArrivalTime,
    stayPurpose,
    preferences: preferences.length > 0 ? preferences : null,
    vehiclePlate: preferences.includes('Parking Space Required') || vehiclePlate ? vehiclePlate : null,
    emergencyContactName,
    emergencyContactPhone,
    specialRequests,
    submittedAt: new Date().toISOString(),
  };

  return {
    guestsCount,
    estimatedArrivalTime,
    emergencyContactName,
    emergencyContactPhone,
    specialRequests,
    bookingDetails: structured,
  };
}

/**
 * Safely parse and normalize booking_details from a DB reservation row.
 */
function normalizeBookingDetails(row) {
  if (!row) return null;
  let parsed = {};
  if (row.booking_details) {
    if (typeof row.booking_details === 'string') {
      try {
        parsed = JSON.parse(row.booking_details) || {};
      } catch {
        parsed = {};
      }
    } else if (typeof row.booking_details === 'object') {
      parsed = row.booking_details;
    }
  }

  return {
    guestsCount: parsed.guestsCount ?? row.guests_count ?? null,
    additionalGuestNames: Array.isArray(parsed.additionalGuestNames) ? parsed.additionalGuestNames : null,
    estimatedArrivalTime: parsed.estimatedArrivalTime ?? row.estimated_arrival_time ?? null,
    stayPurpose: parsed.stayPurpose ?? null,
    preferences: Array.isArray(parsed.preferences) ? parsed.preferences : null,
    vehiclePlate: parsed.vehiclePlate ?? null,
    emergencyContactName: parsed.emergencyContactName ?? row.emergency_contact_name ?? null,
    emergencyContactPhone: parsed.emergencyContactPhone ?? row.emergency_contact_phone ?? null,
    specialRequests: parsed.specialRequests ?? row.special_requests ?? null,
    submittedAt: parsed.submittedAt ?? row.created_at ?? null,
  };
}

module.exports = {
  sanitizeBookingDetails,
  normalizeBookingDetails,
};
