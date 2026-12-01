jest.mock('../src/db/pool', () => ({
  query: jest.fn(),
  withTransaction: jest.fn(),
}));

jest.mock('../src/core/audit/audit.service', () => ({
  record: jest.fn().mockResolvedValue(true),
}));

jest.mock('../src/modules/notifications/notifications.service', () => ({
  dispatchNotification: jest.fn().mockResolvedValue(true),
}));

jest.mock('../src/modules/chat/chat.repository', () => ({
  findOrCreateDirectThread: jest.fn().mockResolvedValue({ id: 99 }),
}));

jest.mock('../src/modules/chat/chat.service', () => ({
  publishSystemEventMessage: jest.fn().mockResolvedValue({ id: 500 }),
}));

const pool = require('../src/db/pool');
const ExtensionsService = require('../src/modules/extensions/extensions.service');
const ContactService = require('../src/modules/contact/contact.service');
const ContactRepository = require('../src/modules/contact/contact.repository');

describe('Stay Extensions & Floating Contact Desk Integration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('Enforces 1-night maximum extension rule on creation', async () => {
    pool.query.mockResolvedValueOnce([
      {
        id: 1,
        reservation_code: 'BFA-202611-0001',
        property_id: 1,
        apartment_id: 2,
        status: 'CHECKED_IN',
        check_in_date: '2026-11-28',
        check_out_date: '2026-11-29',
      },
    ]);
    await expect(
      ExtensionsService.createExtensionRequest(
        { reservationCode: 'BFA-202611-0001', requestedNights: 2 },
        { id: 5, role: 'RECEPTIONIST', propertyId: 1, name: 'Rec' }
      )
    ).rejects.toThrow(/1-night maximum stay policy/i);
  });

  test('Blocks RECEPTIONIST and OWNER from approving stay extensions (RBAC)', async () => {
    await expect(
      ExtensionsService.reviewExtension(
        10,
        { decision: 'APPROVED' },
        { id: 5, role: 'RECEPTIONIST', propertyId: 1, name: 'Rec' }
      )
    ).rejects.toThrow(/Only Managers, Operations Managers/i);

    await expect(
      ExtensionsService.reviewExtension(
        10,
        { decision: 'APPROVED' },
        { id: 6, role: 'OWNER', name: 'Owner' }
      )
    ).rejects.toThrow(/Only Managers, Operations Managers/i);
  });

  test('Blocks approval when a conflicting reservation exists for the extended night', async () => {
    pool.query
      .mockResolvedValueOnce([{ id: 10, property_id: 1, status: 'PENDING_MANAGER_REVIEW' }])
      .mockResolvedValueOnce([]);
    pool.withTransaction.mockImplementation(async (fn) => {
      const client = {
        query: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: 10,
              extension_reference: 'BFA-EXT-2026-00001',
              property_id: 1,
              apartment_id: 2,
              reservation_id: 1,
              original_check_out_date: '2026-11-29',
              requested_check_out_date: '2026-11-30',
              status: 'PENDING_MANAGER_REVIEW',
              requested_by_user_id: 5,
              approved_nightly_rate: 85000,
            },
          ])
          .mockResolvedValueOnce([{ reservation_code: 'BFA-202611-0099' }]),
      };
      return fn(client);
    });

    await expect(
      ExtensionsService.reviewExtension(
        10,
        { decision: 'APPROVED' },
        { id: 7, role: 'OPERATIONS_MANAGER', propertyId: 1, name: 'Mgr' }
      )
    ).rejects.toThrow(/Conflicting reservation #BFA-202611-0099/i);
  });

  test('Returns 409 Conflict when extension is already reviewed (concurrent approval guard)', async () => {
    pool.query
      .mockResolvedValueOnce([{ id: 10, property_id: 1, status: 'APPROVED_AWAITING_GUEST' }])
      .mockResolvedValueOnce([]);
    pool.withTransaction.mockImplementation(async (fn) => {
      const client = {
        query: jest.fn().mockResolvedValue([
          {
            id: 10,
            extension_reference: 'BFA-EXT-2026-00001',
            property_id: 1,
            status: 'APPROVED_AWAITING_GUEST',
            requested_by_user_id: 5,
            approved_nightly_rate: 85000,
          },
        ]),
      };
      return fn(client);
    });

    await expect(
      ExtensionsService.reviewExtension(
        10,
        { decision: 'APPROVED' },
        { id: 7, role: 'MANAGER', propertyId: 1, name: 'Mgr' }
      )
    ).rejects.toThrow(/already been reviewed/i);
  });

  test('Generates valid PDF buffer for a stay extension', async () => {
    pool.query
      .mockResolvedValueOnce([
        {
          id: 10,
          extension_reference: 'BFA-EXT-2026-00001',
          original_reservation_code: 'BFA-202611-0001',
          status: 'CONFIRMED',
          guest_name: 'Dr. Folake Alabi',
          guest_email: 'folake@example.com',
          guest_phone: '+2348031234567',
          property_id: 1,
          property_name: 'Grand Horizon Tower',
          property_code: 'GHT',
          unit_name: 'Deluxe Suite',
          unit_number: '101',
          original_check_in_date: '2026-11-28',
          original_check_out_date: '2026-11-29',
          requested_check_out_date: '2026-11-30',
          approved_check_out_date: '2026-11-30',
          requested_nights: 1,
          approved_nightly_rate: 85000,
          additional_charges: 0,
          extension_total_amount: 85000,
          guest_decision: 'ACCEPTED',
          payment_method: 'BANK_TRANSFER',
          payment_status: 'VERIFIED',
          manager_name: 'Operations Manager',
          reviewed_by_manager_id: 7,
          reviewed_by_manager_role: 'OPERATIONS_MANAGER',
          payment_verifier_name: 'Receptionist',
        },
      ])
      .mockResolvedValueOnce([]);

    const pdf = await ExtensionsService.generateExtensionPdfBuffer(10, {
      id: 7,
      role: 'OPERATIONS_MANAGER',
      propertyId: 1,
    });
    expect(Buffer.isBuffer(pdf)).toBe(true);
    expect(pdf.slice(0, 5).toString('utf8')).toBe('%PDF-');
  });

  test('ContactService.claimInquiry enforces Manager RBAC and atomic 409 Conflict', async () => {
    await expect(
      ContactService.claimInquiry(12, { id: 5, role: 'RECEPTIONIST', propertyId: 1 })
    ).rejects.toThrow(/Only a Manager or Admin/i);

    jest.spyOn(ContactRepository, 'findById').mockResolvedValue({
      id: 12,
      inquiry_reference: 'BFA-INQ-2026-00001',
      property_id: 1,
      current_assignee_id: 5,
      current_assignee_role: 'RECEPTIONIST',
      claimed_by_manager_id: 8,
    });

    pool.query.mockResolvedValueOnce({ affectedRows: 0 });

    await expect(
      ContactService.claimInquiry(12, { id: 7, role: 'OPERATIONS_MANAGER', propertyId: 1 })
    ).rejects.toThrow(/already been claimed/i);
  });

  test('ContactService.lookupByAccessCode requires cryptographic access code (rejects email-only) and hides internal notes', async () => {
    const bcrypt = require('bcryptjs');
    const validHash = bcrypt.hashSync('BFA-KEY-1234', 4);

    jest.spyOn(ContactRepository, 'findByReference').mockResolvedValue({
      id: 15,
      inquiry_reference: 'BFA-INQ-2026-00015',
      client_name: 'Guest User',
      client_email: 'guest@example.com',
      client_phone: '+2348030001111',
      client_access_code_hash: validHash,
      inquiry_department: 'COMPLAINT',
      inquiry_category: 'COMPLAINT',
      inquiry_subject: 'AC Check',
      inquiry_message: 'Please check AC',
      status: 'IN_PROGRESS',
      linked_extension_id: null,
      internal_notes: 'SECRET STAFF NOTE',
    });
    jest.spyOn(ContactRepository, 'getMessages').mockResolvedValue([
      { id: 1, sender_type: 'STAFF', message_body: 'Technician dispatched.' },
    ]);
    pool.query.mockResolvedValue([]);

    // Email alone without accessCode must be rejected
    await expect(
      ContactService.lookupByAccessCode({
        inquiryReference: 'BFA-INQ-2026-00015',
        email: 'guest@example.com',
      })
    ).rejects.toThrow(/Access Code are required/i);

    const res = await ContactService.lookupByAccessCode({
      inquiryReference: 'BFA-INQ-2026-00015',
      accessCode: 'BFA-KEY-1234',
    });

    expect(res.token).toBeTruthy();
    expect(res.inquiry.inquiryReference).toBe('BFA-INQ-2026-00015');
    expect(res.inquiry.internal_notes).toBeUndefined();
    expect(res.messages).toHaveLength(1);
  });
});
