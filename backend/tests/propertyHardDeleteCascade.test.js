jest.mock('../src/db/pool', () => ({
  isPostgres: jest.fn(() => true),
  query: jest.fn(),
  withTransaction: jest.fn(),
}));

jest.mock('../src/modules/properties/properties.repository', () => ({
  findById: jest.fn(),
  getActiveReservationsCount: jest.fn(),
  update: jest.fn(),
}));

jest.mock('../src/core/audit/audit.service', () => ({ record: jest.fn() }));
jest.mock('fs', () => ({
  existsSync: jest.fn(() => true),
  unlinkSync: jest.fn(),
}));

const pool = require('../src/db/pool');
const PropertiesRepository = require('../src/modules/properties/properties.repository');
const AuditService = require('../src/core/audit/audit.service');
const fs = require('fs');
const PropertiesService = require('../src/modules/properties/properties.service');

describe('property hard-delete cascade', () => {
  beforeEach(() => jest.clearAllMocks());

  test('deletes apartments and property-owned rows while preserving users and employees', async () => {
    const conn = { query: jest.fn(async (sql, params = []) => {
      if (/SELECT id FROM properties/i.test(sql)) return [[{ id: 42 }], []];
      if (/SELECT id FROM apartments/i.test(sql)) return [[{ id: 101 }], []];
      if (/SELECT file_path FROM media_assets/i.test(sql)) {
        return [[{ file_path: 'uploads/property-42.jpg' }], []];
      }
      if (/information_schema/i.test(sql) && params[0] === 'apartments') return [[], []];
      if (/information_schema/i.test(sql) && params[0] === 'properties') return [[
        { table_name: 'apartments', column_name: 'property_id', delete_rule: 'NO ACTION' },
        { table_name: 'users', column_name: 'property_id', delete_rule: 'SET NULL' },
        { table_name: 'employees', column_name: 'property_id', delete_rule: 'SET NULL' },
      ], []];
      return [{}, []];
    }) };
    PropertiesRepository.findById.mockResolvedValue({ id: 42, name: 'Test Property', code: 'TEST-42' });
    pool.withTransaction.mockImplementation(async (callback) => callback(conn));

    const result = await PropertiesService.archiveOrDeleteProperty(
      42, { id: 7, role: 'ADMIN' }, null, { mode: 'delete' }
    );

    expect(result.action).toBe('DELETED');
    const calls = conn.query.mock.calls.map(([sql]) => sql);
    expect(calls.some((sql) => /DELETE FROM "apartments" WHERE "property_id" (IN|=)/i.test(sql))).toBe(true);
    expect(calls.some((sql) => /DELETE FROM "users"/i.test(sql))).toBe(false);
    expect(calls.some((sql) => /DELETE FROM "employees"/i.test(sql))).toBe(false);
    expect(fs.existsSync).toHaveBeenCalledWith('uploads/property-42.jpg');
    expect(fs.unlinkSync).toHaveBeenCalledWith('uploads/property-42.jpg');
    expect(AuditService.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'PROPERTY_DELETED' }));
  });
});
