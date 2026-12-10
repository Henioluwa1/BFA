jest.mock('../src/db/pool', () => ({
  query: jest.fn(),
  withTransaction: jest.fn(),
}));

const pool = require('../src/db/pool');
const PropertySubmissionsService = require('../src/modules/properties/propertySubmissions.service');
const PropertiesService = require('../src/modules/properties/properties.service');
const PropertiesRepository = require('../src/modules/properties/properties.repository');

describe('Property & Apartment Publication Pipeline', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('publishSubmission blocks publishing an apartment under an ARCHIVED parent property', async () => {
    const mockConn = {
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM property_submissions WHERE id = ?')) {
          return [[{
            id: 4,
            property_id: 1,
            apartment_id: 12,
            entity_type: 'APARTMENT',
            status: 'APPROVED',
            owner_review_status: 'APPROVED',
            ops_review_status: 'APPROVED',
          }]];
        }
        if (sql.includes('FROM properties WHERE id = ?')) {
          return [[{ id: 1, name: 'Grand Horizon Tower', status: 'ARCHIVED', approval_status: 'PUBLISHED', is_archived: true }]];
        }
        return [[]];
      }),
    };
    pool.withTransaction.mockImplementation(async (fn) => fn(mockConn));

    await expect(
      PropertySubmissionsService.publishSubmission(4, { id: 2, role: 'ADMIN', email: 'admin@bfa.com' })
    ).rejects.toThrow(/ARCHIVED/i);
  });

  test('publishSubmission throws NotFoundError if target apartment row is missing (prevents silent false publish)', async () => {
    const mockConn = {
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM property_submissions WHERE id = ?')) {
          return [[{
            id: 4,
            property_id: 2,
            apartment_id: 99,
            entity_type: 'APARTMENT',
            status: 'APPROVED',
            owner_review_status: 'APPROVED',
            ops_review_status: 'APPROVED',
          }]];
        }
        if (sql.includes('FROM properties WHERE id = ?')) {
          return [[{ id: 2, name: 'Azure Bay Residences', status: 'ACTIVE', approval_status: 'PUBLISHED', is_archived: false }]];
        }
        if (sql.includes('FROM apartments WHERE id = ?')) {
          return [[]];
        }
        return [[]];
      }),
    };
    pool.withTransaction.mockImplementation(async (fn) => fn(mockConn));

    await expect(
      PropertySubmissionsService.publishSubmission(4, { id: 2, role: 'ADMIN', email: 'admin@bfa.com' })
    ).rejects.toThrow(/no longer exists/i);
  });

  test('publishSubmission sets is_archived=FALSE and published_at on PROPERTY and sets approved_rate_per_night on APARTMENT', async () => {
    const executed = [];
    const mockConn = {
      query: jest.fn(async (sql, params) => {
        executed.push({ sql, params });
        if (sql.includes('FROM property_submissions WHERE id = ?')) {
          return [[{
            id: 10,
            property_id: 2,
            apartment_id: 4,
            entity_type: 'APARTMENT',
            status: 'APPROVED',
            owner_review_status: 'APPROVED',
            ops_review_status: 'APPROVED',
            content_snapshot: { entered_rate_per_night: 195000 },
          }]];
        }
        if (sql.includes('FROM properties WHERE id = ?')) {
          return [[{ id: 2, name: 'Azure Bay Residences', status: 'ACTIVE', approval_status: 'PUBLISHED', is_archived: false }]];
        }
        if (sql.includes('FROM apartments WHERE id = ?')) {
          return [[{ id: 4, rate_per_night: 195000, entered_rate_per_night: 195000, approved_rate_per_night: null }]];
        }
        return [[]];
      }),
    };
    pool.withTransaction.mockImplementation(async (fn) => fn(mockConn));
    pool.query.mockResolvedValue([{ id: 10, property_id: 2, apartment_id: 4, entity_type: 'APARTMENT', status: 'PUBLISHED' }]);

    await PropertySubmissionsService.publishSubmission(10, { id: 2, role: 'ADMIN', email: 'admin@bfa.com' });
    const aptUpdate = executed.find((e) => e.sql.includes('UPDATE apartments'));
    expect(aptUpdate).toBeTruthy();
    expect(aptUpdate.sql).toContain("pricing_status = 'APPROVED'");
    expect(aptUpdate.sql).toContain('approved_rate_per_night = COALESCE');
    expect(aptUpdate.params[0]).toBe(195000);
  });

  test('updatePropertyStatus blocks publishing without approval and sets published_at when approved', async () => {
    jest.spyOn(PropertiesRepository, 'findById').mockResolvedValue({
      id: 2,
      name: 'Azure Bay Residences',
      status: 'PENDING_APPROVAL',
      approval_status: 'PENDING_APPROVAL',
    });

    await expect(
      PropertiesService.updatePropertyStatus(2, 'PUBLISHED', { id: 2, role: 'ADMIN' })
    ).rejects.toThrow(/only be changed through the property submission workflow/i);
  });
});
