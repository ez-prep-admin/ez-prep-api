import { GUARDS_METADATA } from '@nestjs/common/constants';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ContactVerificationController } from './contact-verification.controller';

describe('ContactVerificationController', () => {
  const contacts = { verifyPhone: jest.fn(), verifyEmail: jest.fn() };
  const controller = new ContactVerificationController(contacts as never);
  const user = { id: 'user-1' } as never;

  it('requires a signed-in user', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, ContactVerificationController),
    ).toEqual([JwtAuthGuard]);
  });

  it('verifies for the caller only', async () => {
    contacts.verifyPhone.mockResolvedValue({ id: 'user-1' });
    contacts.verifyEmail.mockResolvedValue({ id: 'user-1' });

    await expect(
      controller.verifyPhone(user, { accessToken: 'a' }),
    ).resolves.toEqual({
      message: 'Mobile number verified',
      data: { id: 'user-1' },
    });
    await expect(
      controller.verifyEmail(user, { accessToken: 'b' }),
    ).resolves.toEqual({
      message: 'Email verified',
      data: { id: 'user-1' },
    });
    expect(contacts.verifyPhone).toHaveBeenCalledWith('user-1', 'a');
    expect(contacts.verifyEmail).toHaveBeenCalledWith('user-1', 'b');
  });
});
