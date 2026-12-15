jest.mock('../src/db/pool', () => ({ query: jest.fn() }));
jest.mock('../src/core/audit/audit.service', () => ({ log: jest.fn().mockResolvedValue(true) }));
jest.mock('../src/modules/businessEvents/businessEvents.service', () => ({ enqueue: jest.fn().mockResolvedValue(true), processPending: jest.fn().mockResolvedValue(true) }));

const PropertySubmissionsService = require('../src/modules/properties/propertySubmissions.service');
const BusinessEventsService = require('../src/modules/businessEvents/businessEvents.service');
const pool = require('../src/db/pool');

describe('Conditional Administrator property approval', () => {
  test('requires an active ADMIN and skips suspended/deactivated administrators', async () => {
    const conn = { query: jest.fn().mockResolvedValue([[{ id: 31 }]]) };
    expect((await PropertySubmissionsService.getAdminStageState(conn)).required).toBe(true);
    conn.query.mockResolvedValue([[]]);
    expect((await PropertySubmissionsService.getAdminStageState(conn)).required).toBe(false);
  });

  test('new property submissions persist PENDING only when an eligible ADMIN exists', async () => {
    pool.query.mockResolvedValue([{ id: 9 }]);
    const statements = [];
    const conn = { query: jest.fn(async (sql, params) => {
      statements.push({ sql, params });
      if (sql.includes('FROM properties')) return [[{ id: 4, created_by: 9 }]];
      if (sql.includes('MAX(version_number)')) return [[{ max_ver: 0 }]];
      if (sql.includes("role = 'ADMIN'")) return [[{ id: 31 }]];
      if (sql.includes('INSERT INTO property_submissions')) return [{ insertId: 55 }];
      return [[]];
    }) };
    await PropertySubmissionsService.createSubmission({
      propertyId: 4, submissionType: 'CONTENT_UPDATE', contentSnapshot: {}, user: { id: 9, role: 'MANAGER' },
      transactionConn: conn, deferDelivery: true,
    });
    const insert = statements.find((entry) => entry.sql.includes('INSERT INTO property_submissions'));
    expect(insert.params).toContain('PENDING');
    expect(BusinessEventsService.enqueue).toHaveBeenCalled();
  });
});
