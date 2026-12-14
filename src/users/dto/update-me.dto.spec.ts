import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { UpdateMeDto } from './update-me.dto';

describe('UpdateMeDto through the request pipeline', () => {
  // Same options as main.ts.
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
    transformOptions: { enableImplicitConversion: true },
  });
  const run = (body: object) =>
    pipe.transform(body, { type: 'body', metatype: UpdateMeDto });

  it('rejects a phone number', async () => {
    await expect(run({ phoneNumber: '+919876543210' })).rejects.toThrow(
      BadRequestException,
    );
  });

  it('passes an email on so the service can explain the rule', async () => {
    await expect(run({ email: 'me@example.com' })).resolves.toMatchObject({
      email: 'me@example.com',
    });
  });

  it('accepts a normal profile edit', async () => {
    await expect(run({ bio: 'hello' })).resolves.toMatchObject({
      bio: 'hello',
    });
  });
});
