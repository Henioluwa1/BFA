const pool = require('../src/db/pool');
const BusinessEventsService = require('../src/modules/businessEvents/businessEvents.service');

jest.mock('../src/db/pool', () => ({
  query: jest.fn(),
  withTransaction: jest.fn(),
}));

describe('business event outbox', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  test('persists the event through the caller transaction', async () => {
    const conn = { query: jest.fn().mockResolvedValue([{ insertId: 34 }, []]) };

    const id = await BusinessEventsService.enqueue(conn, {
      eventKey: 'PROPERTY_SUBMISSION_CREATED:34',
      eventType: 'PROPERTY_SUBMITTED_FOR_APPROVAL',
      ownerModule: 'properties',
      entityType: 'property_submission',
      entityId: 34,
      propertyId: 8,
      actorUserId: 12,
      payload: { submissionId: 34 },
    });

    expect(id).toBe(34);
    expect(conn.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO business_events'),
      expect.arrayContaining(['PROPERTY_SUBMISSION_CREATED:34', 'PROPERTY_SUBMITTED_FOR_APPROVAL', 'properties'])
    );
  });

  test('retries a failed delivery, then records successful delivery', async () => {
    const event = { id: 9, event_key: 'PROPERTY_SUBMISSION_CREATED:9', event_type: 'PROPERTY_SUBMITTED_FOR_APPROVAL', owner_module: 'properties', entity_type: 'property_submission', payload: '{}', attempt_count: 1 };
    jest.spyOn(BusinessEventsService, 'claimBatch').mockResolvedValue([event]);
    const delivery = jest.spyOn(BusinessEventsService, 'deliver')
      .mockRejectedValueOnce(new Error('temporary chat outage'))
      .mockResolvedValueOnce(undefined);
    pool.withTransaction.mockImplementation(async (callback) => callback({ query: jest.fn().mockResolvedValue([{ affectedRows: 1 }, []]) }));

    await expect(BusinessEventsService.processPending()).resolves.toEqual([{ id: 9, status: 'RETRY' }]);
    expect(pool.withTransaction.mock.calls[0][0]).toBeInstanceOf(Function);

    await expect(BusinessEventsService.processPending()).resolves.toEqual([{ id: 9, status: 'DELIVERED' }]);
    expect(pool.withTransaction).toHaveBeenCalledTimes(2);
    expect(delivery).toHaveBeenCalledTimes(2);
  });
});
