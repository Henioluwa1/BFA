const fs = require('fs');
const path = require('path');
const ReportsService = require('../src/modules/reports/reports.service');

describe('Financial PDF Generation Regression', () => {
  test('reports.service.js uses PostgreSQL TO_CHAR instead of MySQL DATE_FORMAT', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../src/modules/reports/reports.service.js'),
      'utf8'
    );
    expect(src).not.toMatch(/DATE_FORMAT\s*\(/i);
    expect(src).toMatch(/TO_CHAR\s*\(/i);
  });

  test('generateFinancialPDF produces a valid PDF stream with Date objects and null optional fields', async () => {
    const mockData = {
      summary: {
        totalRevenue: 250000,
        totalCollected: 150000,
        totalOutstanding: 100000,
        totalExpenses: 25000,
        netProfit: 125000,
        reservationCount: 2,
      },
      reservations: [
        {
          reservation_code: 'RES-TEST-001',
          property_name: 'Azure Bay Residences',
          tenant_name: 'Jane Doe',
          check_in_date: new Date('2026-12-01T00:00:00.000Z'),
          total_amount: 150000,
          status: 'CONFIRMED',
        },
        {
          reservation_code: null,
          property_name: null,
          tenant_name: null,
          check_in_date: null,
          total_amount: null,
          status: null,
        },
      ],
    };

    const stream = ReportsService.generateFinancialPDF(mockData, 'All Properties');
    const buf = await new Promise((resolve, reject) => {
      const chunks = [];
      stream.on('data', (c) => chunks.push(c));
      stream.on('end', () => resolve(Buffer.concat(chunks)));
      stream.on('error', reject);
    });

    expect(buf.length).toBeGreaterThan(500);
    expect(buf.slice(0, 5).toString('utf8')).toBe('%PDF-');
  });

  test('generateFinancialPDF handles empty dataset safely', async () => {
    const stream = ReportsService.generateFinancialPDF({ summary: {}, reservations: [] }, 'Property #2');
    const buf = await new Promise((resolve, reject) => {
      const chunks = [];
      stream.on('data', (c) => chunks.push(c));
      stream.on('end', () => resolve(Buffer.concat(chunks)));
      stream.on('error', reject);
    });

    expect(buf.length).toBeGreaterThan(500);
    expect(buf.slice(0, 5).toString('utf8')).toBe('%PDF-');
  });
});
