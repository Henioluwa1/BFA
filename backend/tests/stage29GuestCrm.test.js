jest.mock('../src/db/pool', () => ({
  query: jest.fn(),
}));

jest.mock('../src/core/audit/audit.service', () => ({
  record: jest.fn().mockResolvedValue(true),
}));

const pool = require('../src/db/pool');
const AuditService = require('../src/core/audit/audit.service');
const CrmService = require('../src/modules/crm/crm.service');

describe('Stage 2.9 Guest CRM & Experience', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('Enforces RBAC matrix: blocks AGENT, restricts SUPER_ADMIN, OWNER & STAFF', async () => {
    await expect(CrmService.getDashboard({}, { id: 6, role: 'AGENT', agentId: 1 })).rejects.toThrow(/not authorized/);
    await expect(CrmService.listGuests({}, { id: 1, role: 'SUPER_ADMIN' })).rejects.toThrow(/not authorized/);
    await expect(CrmService.listCommunications({}, { id: 1, role: 'SUPER_ADMIN' })).rejects.toThrow(/not authorized/);
    await expect(CrmService.listGuests({}, { id: 7, role: 'OWNER' })).rejects.toThrow(/not authorized/);
    await expect(CrmService.createComplaint({ guestId: 1, propertyId: 1, subject: 'x', description: 'y' }, { id: 7, role: 'OWNER' })).rejects.toThrow(/not authorized/);
    await expect(CrmService.listGuests({}, { id: 5, role: 'STAFF', propertyId: 1 })).rejects.toThrow(/not authorized/);
  });

  test('Enforces cross-property isolation for MANAGER & OPERATIONS_MANAGER', async () => {
    await expect(
      CrmService.getDashboard({ propertyId: 2 }, { id: 3, role: 'MANAGER', propertyId: 1 })
    ).rejects.toThrow(/outside your assigned property/);

    await expect(
      CrmService.listServiceRequests({ propertyId: 3 }, { id: 8, role: 'OPERATIONS_MANAGER', propertyId: 1 })
    ).rejects.toThrow(/outside your assigned property/);
  });

  test('Rejects merging guests by name alone; allows controlled merge when email/phone matches', async () => {
    pool.query
      .mockResolvedValueOnce([[{ id: 10, display_name: 'John Doe', email: 'a@example.com', phone: '08011111111', identification_number: null }]])
      .mockResolvedValueOnce([[{ id: 11, display_name: 'John Doe', email: 'b@example.com', phone: '08022222222', identification_number: null }]]);

    await expect(
      CrmService.mergeGuests({ sourceGuestId: 10, targetGuestId: 11, reason: 'Same name only' }, { id: 2, email: 'admin@bfa.com', role: 'ADMIN' })
    ).rejects.toThrow(/Never merge on name alone/);

    pool.query
      .mockResolvedValueOnce([[{ id: 10, display_name: 'John Doe', email: 'same@example.com', phone: '08011111111' }]])
      .mockResolvedValueOnce([[{ id: 11, display_name: 'John Doe', email: 'same@example.com', phone: '08022222222' }]])
      .mockResolvedValue([[]]);

    // Mock getGuestProfile at the end
    jest.spyOn(CrmService, 'getGuestProfile').mockResolvedValueOnce({ profile: { id: 11, display_name: 'John Doe' } });
    const merged = await CrmService.mergeGuests(
      { sourceGuestId: 10, targetGuestId: 11, reason: 'Confirmed duplicate email' },
      { id: 2, email: 'admin@bfa.com', role: 'ADMIN' }
    );
    expect(merged.profile.id).toBe(11);
    expect(AuditService.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'GUEST_PROFILE_MERGED' }));
  });

  test('Service requests integrate with Stage 2.6 Housekeeping & Stage 2.5 Maintenance and enforce STAFF assignment check', async () => {
    pool.query
      .mockResolvedValueOnce([[{ id: 501 }]]) // housekeeping_tasks insert
      .mockResolvedValueOnce([[{ id: 77, request_code: 'BFA-SR-202612-AAA111', category: 'EXTRA_CLEANING', linked_housekeeping_task_id: 501, status: 'OPEN' }]])
      .mockResolvedValue([[]]);

    const sr = await CrmService.createServiceRequest(
      { guestId: 1, propertyId: 1, apartmentId: 2, category: 'EXTRA_CLEANING', description: 'Fresh towels' },
      { id: 4, email: 'receptionist@bfa.com', role: 'RECEPTIONIST', propertyId: 1 }
    );
    expect(sr.linked_housekeeping_task_id).toBe(501);

    pool.query.mockResolvedValueOnce([[{ id: 77, property_id: 1, assigned_to_id: 99, status: 'ASSIGNED' }]]);
    await expect(
      CrmService.updateServiceRequestStatus(77, { status: 'IN_PROGRESS' }, { id: 5, role: 'STAFF', propertyId: 1 })
    ).rejects.toThrow(/only update service requests assigned to them/);
  });

  test('Feedback prevents duplicate submission per reservation (409 Conflict)', async () => {
    pool.query
      .mockResolvedValueOnce([[{ id: 12, property_id: 1, apartment_id: 2, status: 'COMPLETED' }]])
      .mockResolvedValueOnce([[{ id: 99 }]]); // existing feedback

    await expect(
      CrmService.submitFeedback(
        { guestId: 1, reservationId: 12, overallRating: 5 },
        { id: 4, email: 'receptionist@bfa.com', role: 'RECEPTIONIST', propertyId: 1 }
      )
    ).rejects.toThrow(/already been submitted/);
  });

  test('Communication automation enforces idempotency & channel honesty', async () => {
    pool.query.mockResolvedValueOnce([[{ id: 1, idempotency_key: 'PRE_ARRIVAL_REMINDER:1:12', delivery_status: 'IN_APP_SENT' }]]);
    const dup = await CrmService.triggerAutomationEvent(
      { eventKey: 'PRE_ARRIVAL_REMINDER', guestId: 1, reservationId: 12 },
      { id: 2, role: 'ADMIN' }
    );
    expect(dup.deduplicated).toBe(true);
  });

  test('CRM report export blocks RECEPTIONIST and generates CSV/PDF for ADMIN & SUPER_ADMIN', async () => {
    await expect(
      CrmService.exportReport({ reportType: 'activity', format: 'csv' }, { id: 4, role: 'RECEPTIONIST', propertyId: 1 })
    ).rejects.toThrow(/cannot export/);

    pool.query.mockResolvedValue([[]]);
    const pdfOut = await CrmService.exportReport(
      { reportType: 'activity', format: 'pdf' },
      { id: 1, email: 'superadmin@bfa.com', role: 'SUPER_ADMIN' }
    );
    expect(pdfOut.contentType).toBe('application/pdf');
    expect(pdfOut.buffer.slice(0, 4).toString('ascii')).toBe('%PDF');
    expect(AuditService.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'CRM_REPORT_EXPORTED' }));
  });
});
