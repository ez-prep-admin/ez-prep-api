import { INestApplication } from '@nestjs/common';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Types } from 'mongoose';
import request from 'supertest';
import { createCommerceHarness } from '../commerce/support/app';
import { restoreHarnessEnv } from '../commerce/support/env';

jest.setTimeout(90000);

/** The booted app end to end; only the MSG91 HTTP call is stubbed. */
describe('contact verification endpoints', () => {
  let mongo: MongoMemoryServer;
  let app: INestApplication;
  let studentId: string;
  let token: string;
  let msg91: jest.SpyInstance;
  const previousAuthKey = process.env.MSG91_AUTH_KEY;

  const msg91Reports = (identifier: string) =>
    msg91.mockResolvedValue(
      new Response(JSON.stringify({ type: 'success', message: identifier })),
    );

  const post = (path: string, body: object) =>
    request(app.getHttpServer())
      .post(`/api/v1/users/me/${path}/verify`)
      .set({ Authorization: `Bearer ${token}` })
      .send(body);

  beforeAll(async () => {
    process.env.MSG91_AUTH_KEY = 'harness-msg91-key';
    msg91 = jest.spyOn(global, 'fetch');
    mongo = await MongoMemoryServer.create();
    const harness = await createCommerceHarness({
      mongoUri: mongo.getUri('contacts'),
      paymentProvider: 'fake',
      accessMode: 'LEGACY',
    });
    app = harness.app;

    const id = new Types.ObjectId();
    studentId = id.toHexString();
    await harness.connection.collection('users').insertOne({
      _id: id,
      name: 'User 3210',
      email: 'user919876543210@temp.ezprep.com',
      phoneNumber: '+919876543210',
      role: 'user',
      isActive: true,
      isDeleted: false,
    });
    token = harness.tokenFor(studentId);
  });

  afterAll(async () => {
    msg91?.mockRestore();
    await app?.close();
    await mongo?.stop();
    restoreHarnessEnv();
    if (previousAuthKey === undefined) {
      delete process.env.MSG91_AUTH_KEY;
    } else {
      process.env.MSG91_AUTH_KEY = previousAuthKey;
    }
  });

  it('requires a signed-in user', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/users/me/email/verify')
      .send({ accessToken: 'tok' })
      .expect(401);
  });

  it('accepts only an access token, never an address', async () => {
    await post('email', {
      accessToken: 'tok',
      email: 'typed@example.com',
    }).expect(400);
    await post('phone', {}).expect(400);
    expect(msg91).not.toHaveBeenCalled();
  });

  it('refuses a phone token on the email route with 400', async () => {
    msg91Reports('919000000000');

    const response = await post('email', { accessToken: 'tok' }).expect(400);

    expect(response.body.error).toBe('OTP_VERIFICATION_FAILED');
  });

  it('attaches the address MSG91 reports', async () => {
    msg91Reports('Riya@Example.com');

    const response = await post('email', { accessToken: 'tok' }).expect(200);

    expect(response.body.data).toMatchObject({
      id: studentId,
      email: 'riya@example.com',
      emailVerified: true,
      phoneVerified: true,
    });
  });

  it('will not replace a verified address', async () => {
    msg91Reports('other@example.com');

    const response = await post('email', { accessToken: 'tok' }).expect(409);

    expect(response.body.error).toBe('EMAIL_ALREADY_SET');
  });

  it('closes the unverified PATCH path', async () => {
    const patch = (body: object) =>
      request(app.getHttpServer())
        .patch('/api/v1/users/me')
        .set({ Authorization: `Bearer ${token}` })
        .send(body);

    const email = await patch({ email: 'other@example.com' }).expect(400);
    expect(email.body.error).toBe('EMAIL_VERIFICATION_REQUIRED');
    await patch({ phoneNumber: '+919000000000' }).expect(400);
    await patch({ email: 'riya@example.com', bio: 'hello' }).expect(200);
  });
});
