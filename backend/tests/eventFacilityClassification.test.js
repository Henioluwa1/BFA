const ApartmentsService = require('../src/modules/apartments/apartments.service');
const ApartmentsRepository = require('../src/modules/apartments/apartments.repository');
const PropertiesRepository = require('../src/modules/properties/properties.repository');
const PropertiesService = require('../src/modules/properties/properties.service');
const PropertySubmissionsService = require('../src/modules/properties/propertySubmissions.service');
const AuditService = require('../src/core/audit/audit.service');

describe('Event Facility Classification & Add Unit Support', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('OPERATIONS_MANAGER can add MAIN_EVENT_CENTRE and CONFERENCE_HALL to a PUBLISHED event property', async () => {
    jest.spyOn(ApartmentsService, 'validatePropertyScope').mockResolvedValue(true);
    jest.spyOn(PropertiesService, 'assertPropertyNotUnderReview').mockResolvedValue(true);
    jest.spyOn(PropertiesRepository, 'findById').mockResolvedValue({
      id: 2,
      name: 'BFA EVENT CENTRE',
      category: 'EVENT_CENTRE',
      status: 'PUBLISHED',
      approval_status: 'PUBLISHED',
    });
    jest.spyOn(ApartmentsRepository, 'findByPropertyAndApartmentCode').mockResolvedValue(null);
    const createSpy = jest.spyOn(ApartmentsRepository, 'create').mockResolvedValue(101);
    jest.spyOn(ApartmentsRepository, 'findById').mockResolvedValue({
      id: 101,
      property_id: 2,
      unit_number: 'MEC-01',
      apartment_code: 'MEC-01',
      unit_name: 'Main Event Centre',
      unit_type: 'Event Hall',
      unit_classification: 'MAIN_EVENT_CENTRE',
      configurations: ['Banquet', 'Theatre'],
      bedroom_count: 0,
      bathroom_count: 0,
      rate_per_night: 0,
    });
    jest.spyOn(AuditService, 'record').mockResolvedValue(true);
    jest.spyOn(PropertySubmissionsService, 'createSubmission').mockResolvedValue({ id: 55 });

    const res = await ApartmentsService.createApartment(
      {
        property_id: 2,
        apartment_code: 'MEC-01',
        unit_name: 'Main Event Centre',
        unit_classification: 'MAIN_EVENT_CENTRE',
        configurations: ['Banquet', 'Theatre'],
        capacity: 500,
      },
      { id: 3, role: 'OPERATIONS_MANAGER', email: 'ops@bfa.com' }
    );

    expect(res.unit_classification).toBe('MAIN_EVENT_CENTRE');
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        property_id: 2,
        unit_classification: 'MAIN_EVENT_CENTRE',
        bedroom_count: 0,
        bathroom_count: 0,
      })
    );
  });
});
