import { Body, Controller, Get, Param, ParseIntPipe, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../identity/permissions';
import { Account, ConnectorService } from './connector.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/connector')
export class ConnectorController {
  constructor(private readonly svc: ConnectorService) {}

  /** 凭据是否就绪（只报有无，不回显）、报告清单、授权店铺、最近 200 个任务。 */
  @Get('status')
  @RequirePermission('platform.connector.view')
  status() {
    return this.svc.status();
  }

  /** 登记 / 修改授权店铺（refresh token 只填环境变量名）。 */
  @Post('accounts')
  @RequirePermission('platform.connector.manage')
  save(@Body() body: Partial<Account>, @Req() req: AuthedRequest) {
    return this.svc.saveAccount(body, req.user);
  }

  /** 列出广告授权下的广告账户（profileId、国家、币种、站点），登记店铺时选用。 */
  @Post('ads-profiles')
  @RequirePermission('platform.connector.manage')
  adsProfiles(@Body() body: { region?: string; refreshTokenEnv?: string }) {
    return this.svc.adsProfiles(body ?? {});
  }

  /** 立即排今天的任务并推进一轮（与定时任务相同）。 */
  @Post('run')
  @RequirePermission('platform.connector.manage')
  async run() {
    return (await this.svc.cycle()) ?? { busy: true };
  }

  @Post('jobs/:id/retry')
  @RequirePermission('platform.connector.manage')
  retry(@Param('id', ParseIntPipe) id: number, @Req() req: AuthedRequest) {
    return this.svc.retry(id, req.user);
  }
}
