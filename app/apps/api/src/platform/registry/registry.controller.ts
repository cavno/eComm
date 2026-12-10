import { Controller, Get, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../identity/permissions';
import { RegistryService } from './registry.service';

@Controller('api/platform/registry')
export class RegistryController {
  constructor(private readonly registry: RegistryService) {}

  /** 平台壳菜单（按当前用户权限过滤）。 */
  @Get('menu')
  menu(@Req() req: Request & { user: AuthUser }) {
    return this.registry.menu(req.user);
  }

  @Get('apps')
  @RequirePermission('platform.registry.view')
  apps() {
    return this.registry.allApps();
  }
}
