import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { UsersModule } from '../users/users.module';
import { ContactVerificationController } from './contact-verification.controller';
import { ContactVerificationService } from './contact-verification.service';

@Module({
  imports: [AuthModule, UsersModule],
  controllers: [ContactVerificationController],
  providers: [ContactVerificationService],
})
export class ContactVerificationModule {}
