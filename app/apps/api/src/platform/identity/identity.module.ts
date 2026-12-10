import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { AuditModule } from '../audit/audit.module';
import { AuthGuard } from './auth.guard';
import { AuthController, IdentityAdminController } from './identity.controller';
import { IdentityService } from './identity.service';

@Module({
  imports: [JwtModule.register({}), AuditModule],
  controllers: [AuthController, IdentityAdminController],
  providers: [IdentityService, { provide: APP_GUARD, useClass: AuthGuard }],
  exports: [IdentityService],
})
export class IdentityModule {}
