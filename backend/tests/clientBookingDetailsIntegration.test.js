const { sanitizeBookingDetails, normalizeBookingDetails } = require('../src/modules/reservations/bookingDetailsHelper');

describe('Client Booking Details Integration', () => {
  test('sanitizes and preserves all submitted fields, multi-select preferences, and conditional fields', () => {
    const payload = {
      guestsCount: 3,
      additionalGuestNames: ['Ada Lovelace', 'Grace Hopper'],
      estimatedArrivalTime: '16:00 - 18:00',
      stayPurpose: 'Business / Corporate',
      preferences: ['Early Check-In Request', 'Parking Space Required', 'Quiet / High-Privacy Suite'],
      vehiclePlate: 'AKR-789XY',
      emergencyContactName: 'Dr. Chidi Obi',
      emergencyContactPhone: '08091234567',
      specialRequests: 'Allergic to feather pillows; please prepare extra towels.',
    };

    const res = sanitizeBookingDetails(payload, 4);

    expect(res.guestsCount).toBe(3);
    expect(res.estimatedArrivalTime).toBe('16:00 - 18:00');
    expect(res.emergencyContactName).toBe('Dr. Chidi Obi');
    expect(res.emergencyContactPhone).toBe('08091234567');
    expect(res.specialRequests).toBe('Allergic to feather pillows; please prepare extra towels.');
    expect(res.bookingDetails).toEqual(expect.objectContaining({
      guestsCount: 3,
      additionalGuestNames: ['Ada Lovelace', 'Grace Hopper'],
      estimatedArrivalTime: '16:00 - 18:00',
      stayPurpose: 'Business / Corporate',
      preferences: ['Early Check-In Request', 'Parking Space Required', 'Quiet / High-Privacy Suite'],
      vehiclePlate: 'AKR-789XY',
      emergencyContactName: 'Dr. Chidi Obi',
      emergencyContactPhone: '08091234567',
      specialRequests: 'Allergic to feather pillows; please prepare extra towels.',
    }));
  });

  test('distinguishes unanswered optional fields (null) without injecting generic defaults', () => {
    const res = sanitizeBookingDetails({ guestsCount: 1 }, 4);
    expect(res.guestsCount).toBe(1);
    expect(res.estimatedArrivalTime).toBeNull();
    expect(res.emergencyContactName).toBeNull();
    expect(res.specialRequests).toBeNull();
    expect(res.bookingDetails.stayPurpose).toBeNull();
    expect(res.bookingDetails.preferences).toBeNull();
    expect(res.bookingDetails.additionalGuestNames).toBeNull();
    expect(res.bookingDetails.vehiclePlate).toBeNull();
  });

  test('rejects bookings where guestsCount exceeds unit capacity with ValidationError', () => {
    expect(() => sanitizeBookingDetails({ guestsCount: 99 }, 2)).toThrow(
      /exceeds this apartment's maximum permitted capacity of 2 guest\(s\)/i
    );
    expect(() => sanitizeBookingDetails({ guestsCount: 0 }, 2)).toThrow(
      /whole number of at least 1/i
    );
  });

  test('normalizes both new JSONB rows and legacy historical reservation rows', () => {
    const legacyRow = {
      id: 42,
      guests_count: null,
      special_requests: 'Late arrival around 9pm',
      emergency_contact_name: 'Jane Doe',
      emergency_contact_phone: '08011112222',
      booking_details: null,
      created_at: '2026-11-01T10:00:00Z',
    };

    const normLegacy = normalizeBookingDetails(legacyRow);
    expect(normLegacy.specialRequests).toBe('Late arrival around 9pm');
    expect(normLegacy.emergencyContactName).toBe('Jane Doe');
    expect(normLegacy.preferences).toBeNull();

    const jsonRow = {
      id: 43,
      booking_details: JSON.stringify({
        guestsCount: 2,
        stayPurpose: 'Leisure / Vacation',
        preferences: ['Extra Pillows / Bedding'],
        estimatedArrivalTime: '14:00 - 16:00 (Standard Check-In)',
      }),
    };

    const normJson = normalizeBookingDetails(jsonRow);
    expect(normJson.guestsCount).toBe(2);
    expect(normJson.stayPurpose).toBe('Leisure / Vacation');
    expect(normJson.preferences).toEqual(['Extra Pillows / Bedding']);
    expect(normJson.estimatedArrivalTime).toBe('14:00 - 16:00 (Standard Check-In)');
  });
});
