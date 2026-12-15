jest.mock('../src/db/pool', () => ({
  query: jest.fn(),
  withTransaction: jest.fn(),
  isPostgres: jest.fn(() => false),
}));

jest.mock('fs', () => ({
  existsSync: jest.fn(() => true),
  mkdirSync: jest.fn(),
  writeFileSync: jest.fn(),
  unlinkSync: jest.fn(),
}));

const pool = require('../src/db/pool');
const EventSpacesService = require('../src/modules/eventSpaces/eventSpaces.service');

describe('event-space media persistence', () => {
  beforeEach(() => jest.clearAllMocks());

  test('persists multiple ordered images against the selected event space', async () => {
    pool.query.mockResolvedValueOnce([{ id: 44, property_id: 7, status: 'ACTIVE' }]);
    const connectionQueries = [];
    const conn = {
      query: jest.fn(async (sql, params) => {
        connectionQueries.push({ sql, params });
        if (sql.startsWith('INSERT INTO media_assets')) {
          return [{ insertId: connectionQueries.filter((item) => item.sql.startsWith('INSERT INTO media_assets')).length }];
        }
        return [{}];
      }),
    };
    pool.withTransaction.mockImplementation((callback) => callback(conn));

    const jpeg = Buffer.from([0xff, 0xd8, 0xff]).toString('base64');
    const result = await EventSpacesService.uploadMedia(44, [
      { fileData: `data:image/jpeg;base64,${jpeg}`, fileType: 'image/jpeg', display_order: 0, isPrimary: true },
      { fileData: `data:image/jpeg;base64,${jpeg}`, fileType: 'image/jpeg', display_order: 1, isPrimary: false },
    ], { id: 9, role: 'MANAGER' });

    const inserts = connectionQueries.filter((item) => item.sql.startsWith('INSERT INTO media_assets'));
    expect(inserts).toHaveLength(2);
    expect(inserts[0].params[0]).toBe(44);
    expect(inserts[0].params[1]).toBe(44);
    expect(inserts[0].params[10]).toBe(0);
    expect(inserts[1].params[10]).toBe(1);
    expect(inserts[0].params[11]).toBe(1);
    expect(inserts[1].params[11]).toBe(0);
    expect(result).toHaveLength(2);
    expect(result.every((item) => item.event_space_id === 44)).toBe(true);
  });
});
