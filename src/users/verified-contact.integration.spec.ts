import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Connection, Model } from 'mongoose';
import { StudentAccountResolver } from '../auth/identity/student-account.resolver';
import { StudentAuthProvider } from '../auth/identity/verified-student-identity';
import { User, UserDocument, UserSchema } from './schemas/user.schema';
import { UsersService } from './users.service';

/**
 * Real MongoDB: the unique indexes and conditional writes are what make these
 * rules hold, and mocks cannot show that.
 */
describe('verified contacts (MongoDB)', () => {
  let mongo: MongoMemoryServer;
  let connection: Connection;
  let model: Model<UserDocument>;
  let users: UsersService;
  let resolver: StudentAccountResolver;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    connection = await mongoose.createConnection(mongo.getUri()).asPromise();
    model = connection.model(User.name, UserSchema) as never;
    await model.init();
    users = new UsersService(
      model,
      undefined as never,
      undefined as never,
      undefined as never,
    );
    // `findOne` populates exams; register the model it looks up.
    connection.model('Exam', new mongoose.Schema({ name: String }));
    resolver = new StudentAccountResolver(users);
  });

  afterAll(async () => {
    await connection?.close();
    await mongo?.stop();
  });

  beforeEach(async () => {
    await model.collection.deleteMany({});
  });

  const signInWithOtp = (phoneNumber: string) =>
    resolver.resolve({ provider: StudentAuthProvider.OTP, phoneNumber });

  const signInWithGoogle = (email: string, googleSub = 'sub-1') =>
    resolver.resolve({
      provider: StudentAuthProvider.GOOGLE,
      googleSub,
      email,
      name: 'Riya',
    });

  const errorCodes = (results: PromiseSettledResult<unknown>[]) =>
    results
      .filter(r => r.status === 'rejected')
      .map(r => (r as PromiseRejectedResult).reason.response.error);

  it('a Google user who adds a phone reaches the same account by OTP', async () => {
    const google = await signInWithGoogle('riya@example.com');
    expect(google.user.phoneVerified).toBe(false);

    await users.setVerifiedPhone(google.user.id, '+919876543210');
    const otp = await signInWithOtp('+919876543210');

    expect(otp.isNewUser).toBe(false);
    expect(otp.user.id).toBe(google.user.id);
    expect(await model.countDocuments()).toBe(1);
  });

  it('an OTP user who adds an email reaches the same account by Google', async () => {
    const otp = await signInWithOtp('+919876543210');

    const updated = await users.setVerifiedEmail(
      otp.user.id,
      'riya@example.com',
    );
    const google = await signInWithGoogle('riya@example.com');

    expect(updated).toMatchObject({
      phoneVerified: true,
      emailVerified: true,
    });
    expect(google.isNewUser).toBe(false);
    expect(google.user.id).toBe(otp.user.id);
    expect(await model.countDocuments()).toBe(1);
  });

  it('gives a number to only one of two accounts claiming it at once', async () => {
    const a = await signInWithGoogle('a@example.com', 'sub-a');
    const b = await signInWithGoogle('b@example.com', 'sub-b');

    const results = await Promise.allSettled([
      users.setVerifiedPhone(a.user.id, '+919876543210'),
      users.setVerifiedPhone(b.user.id, '+919876543210'),
    ]);

    expect(errorCodes(results)).toEqual(['PHONE_IN_USE']);
    expect(await model.countDocuments({ phoneNumber: '+919876543210' })).toBe(
      1,
    );
  });

  it('adds only once when one account verifies two numbers at once', async () => {
    const { user } = await signInWithGoogle('a@example.com');

    const results = await Promise.allSettled([
      users.setVerifiedPhone(user.id, '+919876543210'),
      users.setVerifiedPhone(user.id, '+919000000000'),
    ]);

    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(['CONTACT_CHANGED', 'PHONE_ALREADY_SET']).toContain(
      errorCodes(results)[0],
    );
  });

  it('creates one account for two first sign-ins of the same number', async () => {
    const [first, second] = await Promise.all([
      signInWithOtp('+919876543210'),
      signInWithOtp('+919876543210'),
    ]);

    expect(first.user.id).toBe(second.user.id);
    expect(await model.countDocuments()).toBe(1);
  });

  it('allows many accounts without a phone number', async () => {
    await signInWithGoogle('a@example.com', 'sub-a');
    await signInWithGoogle('b@example.com', 'sub-b');

    expect(await model.countDocuments()).toBe(2);
  });

  it('frees both contacts when an account is deleted', async () => {
    const { user } = await signInWithGoogle('a@example.com');
    await users.setVerifiedPhone(user.id, '+919876543210');
    await users.softDeleteMe(user.id);

    const next = await signInWithOtp('+919876543210');

    expect(next.isNewUser).toBe(true);
    await expect(
      users.setVerifiedEmail(next.user.id, 'a@example.com'),
    ).resolves.toMatchObject({ emailVerified: true });
  });
});
