const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../src/app');
const pool = require('../src/db/pool');

const PASSWORD = 'Bfa2026!Secure';
const ROLE_ACCOUNTS = [
  ['MANAGER', 'manager@bfa.com'],
  ['OWNER', 'owner@bfa.com'],
  ['ADMIN', 'admin@bfa.com'],
  ['OPERATIONS_MANAGER', 'operationsmanager@bfa.com'],
  ['SUPER_ADMIN', 'superadmin@bfa.com'],
  ['RECEPTIONIST', 'receptionist@bfa.com'],
  ['STAFF', 'staff@bfa.com'],
  ['AGENT', 'agent@bfa.com'],
];

describe('Property onboarding upload authority', () => {
  const tokens = new Map();
  let createdPropertyId;
  let scopedTestUserId;
  let scopedTestUserToken;

  beforeAll(async () => {
    for (const [role, email] of ROLE_ACCOUNTS) {
      const response = await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD });
      expect(response.status).toBe(200);
      tokens.set(role, response.body.data.token);
    }
    const email = `property.scope.${Date.now()}@bfa.test`;
    const passwordHash = await bcrypt.hash(PASSWORD, 10);
    await pool.query(
      `INSERT INTO users (name, email, password_hash, role, property_id, status)
       VALUES ('Property Scope Test Manager', ?, ?, 'MANAGER', 1, 'ACTIVE') RETURNING id`,
      [email, passwordHash]
    );
    const users = await pool.query('SELECT id FROM users WHERE email = ? LIMIT 1', [email]);
    scopedTestUserId = users[0].id;
    const login = await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD });
    expect(login.status).toBe(200);
    scopedTestUserToken = login.body.data.token;
  });

  afterAll(async () => {
    if (createdPropertyId) {
      await pool.query('DELETE FROM property_review_comments WHERE property_id = ?', [createdPropertyId]);
      await pool.query('DELETE FROM property_submissions WHERE property_id = ?', [createdPropertyId]);
      await pool.query('DELETE FROM media_assets WHERE entity_type = \'PROPERTY\' AND entity_id = ?', [createdPropertyId]);
      await pool.query('DELETE FROM property_amenities WHERE property_id = ?', [createdPropertyId]);
      await pool.query('DELETE FROM business_events WHERE property_id = ?', [createdPropertyId]).catch(() => {});
      await pool.query('DELETE FROM properties WHERE id = ?', [createdPropertyId]);
    }
    if (scopedTestUserId) {
      await pool.query('DELETE FROM user_property_assignments WHERE user_id = ?', [scopedTestUserId]);
      await pool.query('DELETE FROM users WHERE id = ?', [scopedTestUserId]);
    }
    await pool.closePool();
  });

  test.each(ROLE_ACCOUNTS)('%s create-property authority is enforced by direct API', async (role) => {
    const code = `PA${role.slice(0, 2)}${Date.now().toString().slice(-5)}`;
    const response = await request(app)
      .post('/api/v1/properties')
      .set('Authorization', `Bearer ${tokens.get(role)}`)
      .send({ name: `Authority test ${role}`, code, address: 'Isolated test address' });

    if (role === 'MANAGER') {
      expect(response.status).toBe(201);
      createdPropertyId = response.body.data.id;
      expect(response.body.data.approval_status).toBe('DRAFT');
      expect(response.body.data.status).toBe('DRAFT');
      expect(response.body.data.published_at).toBeFalsy();
    } else {
      expect(response.status).toBe(403);
    }
  });

  test.each(ROLE_ACCOUNTS)('%s edit authority is enforced for a Manager-created draft', async (role) => {
    const response = await request(app)
      .put(`/api/v1/properties/${createdPropertyId}`)
      .set('Authorization', `Bearer ${tokens.get(role)}`)
      .send({ description: `Draft edit check ${role}` });
    expect(response.status).toBe(role === 'MANAGER' ? 200 : 403);
  });

  test.each(ROLE_ACCOUNTS)('%s onboarding submission authority is enforced by direct API', async (role) => {
    const response = await request(app)
      .post(`/api/v1/properties/${createdPropertyId}/submit-approval`)
      .set('Authorization', `Bearer ${tokens.get(role)}`)
      .send();
    expect(response.status).toBe(role === 'MANAGER' ? 409 : 403);
  });

  test.each(ROLE_ACCOUNTS)('%s cannot bypass publication by changing property status directly', async (role) => {
    const response = await request(app)
      .patch(`/api/v1/properties/${createdPropertyId}/status`)
      .set('Authorization', `Bearer ${tokens.get(role)}`)
      .send({ status: 'ACTIVE' });
    expect(response.status).not.toBe(200);
    expect(response.status).toBe(403);
  });

  test('Unapproved draft remains absent from the public property registry', async () => {
    const response = await request(app).get('/api/v1/public/properties');
    expect(response.status).toBe(200);
    const ids = (response.body.data || []).map((property) => Number(property.id));
    expect(ids).not.toContain(Number(createdPropertyId));
  });

  test.each(ROLE_ACCOUNTS)('%s cannot bypass apartment role/scope controls during onboarding', async (role) => {
    const response = await request(app)
      .post('/api/v1/apartments')
      .set('Authorization', `Bearer ${tokens.get(role)}`)
      .send(role === 'MANAGER'
        ? { property_id: createdPropertyId }
        : { property_id: createdPropertyId, unit_number: 'SCOPE-CHECK', unit_name: 'Scope Check Unit' });
    const allowedToReachService = ['MANAGER', 'OPERATIONS_MANAGER'].includes(role);
    if (role === 'MANAGER') {
      expect([400, 422]).toContain(response.status);
    } else {
      expect(response.status).toBe(403);
    }
  });

  test.each(ROLE_ACCOUNTS.filter(([role]) => !['MANAGER', 'OPERATIONS_MANAGER'].includes(role)))('%s cannot upload property media through direct API', async (role) => {
    const response = await request(app)
      .post('/api/v1/properties/1/media')
      .set('Authorization', `Bearer ${tokens.get(role)}`)
      .send({ images: [] });
    expect(response.status).toBe(403);
  });

  test('Operations Manager cannot add onboarding media to a newly created Manager draft', async () => {
    const response = await request(app)
      .post(`/api/v1/properties/${createdPropertyId}/media`)
      .set('Authorization', `Bearer ${tokens.get('OPERATIONS_MANAGER')}`)
      .send({ images: [] });
    expect(response.status).toBe(403);
  });

  test('Manager upload endpoint accepts the authorized role and validates its payload', async () => {
    const response = await request(app)
      .post('/api/v1/properties/1/media')
      .set('Authorization', `Bearer ${tokens.get('MANAGER')}`)
      .send({ images: [] });
    expect([400, 409]).toContain(response.status);
  });

  test('Administrator assignment grants and revokes scoped visibility without changing the primary property', async () => {
    const admin = tokens.get('ADMIN');
    const manager = scopedTestUserToken;
    const assign = await request(app)
      .post('/api/v1/properties/assignments')
      .set('Authorization', `Bearer ${admin}`)
      .send({ userId: scopedTestUserId, propertyId: 2, isPrimary: false });
    expect(assign.status).toBe(200);

    const visible = await request(app)
      .get('/api/v1/properties/2')
      .set('Authorization', `Bearer ${manager}`);
    expect(visible.status).toBe(200);

    const removed = await request(app)
      .delete(`/api/v1/properties/assignments/${scopedTestUserId}/2`)
      .set('Authorization', `Bearer ${admin}`);
    expect(removed.status).toBe(200);
    expect(Number(removed.body.data.primaryPropertyId)).toBe(1);

    const denied = await request(app)
      .get('/api/v1/properties/2')
      .set('Authorization', `Bearer ${manager}`);
    expect(denied.status).toBe(403);
  });
});
