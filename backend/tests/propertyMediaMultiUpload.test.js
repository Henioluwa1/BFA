jest.mock('../src/db/pool', () => ({
  query: jest.fn(),
  withTransaction: jest.fn(),
}));

jest.mock('../src/modules/properties/properties.repository', () => ({
  findById: jest.fn(),
}));

jest.mock('../src/core/audit/audit.service', () => ({
  record: jest.fn().mockResolvedValue(true),
}));

jest.mock('fs', () => ({
  existsSync: jest.fn(() => true),
  mkdirSync: jest.fn(),
  writeFileSync: jest.fn(),
  unlinkSync: jest.fn(),
}));

const pool = require('../src/db/pool');
const fs = require('fs');
const PropertiesRepository = require('../src/modules/properties/properties.repository');
const PropertiesService = require('../src/modules/properties/properties.service');

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M+QBwADhgGAWjR9awAAAABJRU5ErkJggg==';
const user = { id: 7, role: 'MANAGER', propertyId: null };

function setupTransaction({ failOnInsert = false } = {}) {
  let insertCount = 0;
  const conn = {
    query: jest.fn(async (sql) => {
      if (/^INSERT INTO media_assets/i.test(sql.trim())) {
        insertCount += 1;
        if (failOnInsert && insertCount === 2) throw new Error('storage insert failed');
        return [{ insertId: insertCount }];
      }
      if (/^SELECT id, entity_type/i.test(sql.trim())) {
        return [[{ id: insertCount, entity_id: 42, file_url: `/api/v1/public/media/${insertCount}` }]];
      }
      return [[]];
    }),
  };
  let rolledBack = false;
  pool.withTransaction.mockImplementation(async (callback) => {
    try {
      return await callback(conn);
    } catch (error) {
      rolledBack = true;
      throw error;
    }
  });
  return { conn, get rolledBack() { return rolledBack; } };
}

beforeEach(() => {
  jest.clearAllMocks();
  pool.query.mockResolvedValue([]);
  PropertiesRepository.findById.mockResolvedValue({ id: 42, name: 'Test Property' });
});

describe('property media multi-upload pipeline', () => {
  test('persists one image and returns the persisted asset', async () => {
    const tx = setupTransaction();
    const result = await PropertiesService.uploadPropertyMedia(42, [{ fileData: png, fileType: 'image/png', isPrimary: true }], user);

    expect(tx.conn.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO media_assets'), expect.any(Array));
    expect(result).toHaveLength(1);
    expect(result[0].entity_id).toBe(42);
  });

  test('persists every selected image in one transaction and keeps the property association', async () => {
    const tx = setupTransaction();
    const result = await PropertiesService.uploadPropertyMedia(42, [
      { fileData: png, fileType: 'image/png', isPrimary: true, display_order: 0 },
      { fileData: png, fileType: 'image/png', display_order: 1 },
      { fileData: png, fileType: 'image/png', display_order: 2 },
    ], user);

    expect(tx.conn.query.mock.calls.filter(([sql]) => /^INSERT INTO media_assets/i.test(sql.trim()))).toHaveLength(3);
    expect(result).toHaveLength(3);
    expect(result.every((asset) => asset.entity_id === 42)).toBe(true);
  });

  test('rolls back and removes written files when a later image fails', async () => {
    const tx = setupTransaction({ failOnInsert: true });

    await expect(PropertiesService.uploadPropertyMedia(42, [
      { fileData: png, fileType: 'image/png' },
      { fileData: png, fileType: 'image/png' },
    ], user)).rejects.toThrow('storage insert failed');

    expect(tx.rolledBack).toBe(true);
    expect(fs.unlinkSync).toHaveBeenCalled();
  });

  test('retrieves all persisted property images in stored order', async () => {
    pool.query.mockResolvedValue([
      { id: 1, entity_id: 42, display_order: 0 },
      { id: 2, entity_id: 42, display_order: 1 },
    ]);

    const result = await PropertiesService.getPropertyMedia(42, user);
    expect(result).toHaveLength(2);
    expect(pool.query).toHaveBeenCalledWith(expect.stringContaining('ORDER BY is_primary DESC, display_order ASC, id ASC'), [42]);
  });
});
