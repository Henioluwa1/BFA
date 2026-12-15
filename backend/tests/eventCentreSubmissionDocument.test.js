const mockPdfText = [];

jest.mock('../src/db/pool', () => ({
  query: jest.fn(),
}));

jest.mock('pdfkit', () => jest.fn().mockImplementation(() => {
  const chain = {
    on: (event, handler) => { if (event === 'end') chain._onEnd = handler; return chain; },
    rect: () => chain,
    fill: () => chain,
    fillColor: () => chain,
    fontSize: () => chain,
    font: () => chain,
    text: (value) => { mockPdfText.push(String(value)); return chain; },
    moveTo: () => chain,
    lineTo: () => chain,
    strokeColor: () => chain,
    lineWidth: () => chain,
    stroke: () => chain,
    moveDown: () => chain,
    addPage: () => chain,
    image: () => chain,
    end: () => { if (chain._onEnd) chain._onEnd(); },
    y: 100,
    page: { width: 595, height: 842 },
  };
  return chain;
}));

const pool = require('../src/db/pool');
const SubmissionPdfService = require('../src/modules/properties/submissionPdf.service');

const submission = {
  id: 31,
  property_id: 7,
  apartment_id: null,
  entity_type: 'PROPERTY',
  submission_code: 'BFA-SUB-7-V1',
  submission_type: 'NEW_PROPERTY',
  version_number: 1,
  document_version: 1,
  status: 'PENDING_OWNER_APPROVAL',
  submitted_by_name: 'Manager',
  submitted_by_email: 'manager@example.com',
  submitted_at: '2026-12-15T10:00:00.000Z',
  owner_review_status: 'PENDING',
  ops_review_status: 'PENDING',
  content_snapshot: {
    property_type: 'EVENT_VENUE',
    name: 'BFA Event Centre',
    event_spaces: [
      { id: 101, space_code: 'MAIN', name: 'Main Event Centre', description: 'Main hall', capacity: 500, facilities: ['Stage', 'PA system'], hourly_rate: 50000, half_day_rate: 150000, full_day_rate: 250000 },
      { id: 102, space_code: 'CONF', name: 'Conference Hall', description: 'Conference room', capacity: 120, facilities: ['Projector'], hourly_rate: 25000, half_day_rate: 70000, full_day_rate: 120000 },
    ],
  },
  property_name: 'BFA Event Centre',
  property_code: 'BFA-EC',
  property_address: 'Lagos',
  property_city: 'Lagos',
  property_state: 'Lagos',
  property_country: 'Nigeria',
  property_category: 'EVENT_CENTRE',
  property_description: 'A complete event venue.',
  property_amenities_json: [],
  property_technical_specs: {},
};

const media = [
  { id: 1, entity_type: 'PROPERTY', entity_id: 7, event_space_id: null, file_url: '/property.jpg', caption: 'Property', is_primary: true, display_order: 0, file_data: Buffer.from('property') },
  { id: 2, entity_type: 'EVENT_SPACE', entity_id: 101, event_space_id: 101, file_url: '/main-1.jpg', caption: 'Main 1', is_primary: true, display_order: 0, file_data: Buffer.from('main1') },
  { id: 3, entity_type: 'EVENT_SPACE', entity_id: 101, event_space_id: 101, file_url: '/main-2.jpg', caption: 'Main 2', is_primary: false, display_order: 1, file_data: Buffer.from('main2') },
  { id: 4, entity_type: 'EVENT_SPACE', entity_id: 102, event_space_id: 102, file_url: '/conf-1.jpg', caption: 'Conference 1', is_primary: true, display_order: 0, file_data: Buffer.from('conf1') },
];

function arrangeQueries() {
  pool.query
    .mockResolvedValueOnce([submission])
    .mockResolvedValueOnce(media)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([]);
}

describe('event centre submission document', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPdfText.length = 0;
  });

  test('includes both spaces and associates every image with its space', async () => {
    arrangeQueries();
    const data = await SubmissionPdfService.buildDocumentData(31);

    expect(data.event_spaces).toHaveLength(2);
    expect(data.event_spaces[0].name).toBe('Main Event Centre');
    expect(data.event_spaces[0].photos.map((photo) => photo.id)).toEqual([2, 3]);
    expect(data.event_spaces[1].photos.map((photo) => photo.id)).toEqual([4]);
    expect(data.snapshot.event_spaces[1].capacity).toBe(120);
  });

  test('renders event-space details in the generated approval PDF', async () => {
    arrangeQueries();
    const pdf = await SubmissionPdfService.generatePdfBuffer(31);

    expect(Buffer.isBuffer(pdf)).toBe(true);
    expect(mockPdfText.join(' ')).toContain('Main Event Centre');
    expect(mockPdfText.join(' ')).toContain('Conference Hall');
    expect(mockPdfText.join(' ')).toContain('Facilities & Equipment');
    expect(mockPdfText.join(' ')).toContain('Hourly Rate');
  });
});
