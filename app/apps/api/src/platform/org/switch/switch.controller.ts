import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../../identity/permissions';
import { OrgSwitchService } from './switch.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/org/switch')
export class OrgSwitchController {
  constructor(private readonly svc: OrgSwitchService) {}

  @Get('plans')
  @RequirePermission('platform.org.switch.view')
  plans() {
    return this.svc.plans();
  }

  /** 新建方案：template = copy（复制现行组织）| functional（职能制模板）。 */
  @Post('plans')
  @RequirePermission('platform.org.switch.edit')
  create(@Req() req: AuthedRequest, @Body() b: { name?: string; template?: string; effectiveDate?: string }) {
    return this.svc.create(req.user, b ?? {});
  }

  @Get('plans/:id')
  @RequirePermission('platform.org.switch.view')
  plan(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.svc.plan(req.user, id);
  }

  @Put('plans/:id')
  @RequirePermission('platform.org.switch.edit')
  update(@Param('id', ParseIntPipe) id: number, @Body() b: { name?: string; effectiveDate?: string; reason?: string }) {
    return this.svc.update(id, b ?? {});
  }

  /** 新增或修改草稿组织单元。 */
  @Post('plans/:id/units')
  @RequirePermission('platform.org.switch.edit')
  saveUnit(@Param('id', ParseIntPipe) id: number, @Body() b: { code?: string; name?: string; parentCode?: string | null; unitType?: string; tree?: string }) {
    return this.svc.saveUnit(id, b ?? {});
  }

  @Delete('plans/:id/units/:code')
  @RequirePermission('platform.org.switch.edit')
  deleteUnit(@Param('id', ParseIntPipe) id: number, @Param('code') code: string) {
    return this.svc.deleteUnit(id, code);
  }

  /** 人员映射（批量）：[{ empNo, toPosition?, toUnit?, secondaryUnits?, note? }] */
  @Put('plans/:id/map')
  @RequirePermission('platform.org.switch.edit')
  saveMap(@Param('id', ParseIntPipe) id: number, @Body() b: { rows?: { empNo?: string; toPosition?: string; toUnit?: string; secondaryUnits?: string[]; note?: string }[] }) {
    return this.svc.saveMap(id, b?.rows ?? []);
  }

  /** 影响预演（草稿实时计算；提交后为冻结结果）。 */
  @Get('plans/:id/impact')
  @RequirePermission('platform.org.switch.view')
  impact(@Param('id', ParseIntPipe) id: number) {
    return this.svc.impactFor(id);
  }

  @Post('plans/:id/submit')
  @RequirePermission('platform.org.switch.edit')
  submit(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() b: { reason?: string }) {
    return this.svc.submit(req.user, id, b ?? {});
  }

  @Post('plans/:id/decide')
  @RequirePermission('platform.org.switch.approve')
  decide(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() b: { approve?: boolean; note?: string }) {
    return this.svc.decide(req.user, id, b ?? {});
  }

  @Post('plans/:id/cancel')
  @RequirePermission('platform.org.switch.edit')
  cancel(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.svc.cancel(req.user, id);
  }
}
