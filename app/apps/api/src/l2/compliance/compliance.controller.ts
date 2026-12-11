import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthUser, RequirePermission } from '../../platform/identity/permissions';
import { ComplianceService, GATE_ACTIONS } from './compliance.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/compliance')
export class ComplianceController {
  constructor(private readonly svc: ComplianceService) {}

  @Get('matrix')
  @RequirePermission('l2.compliance.view')
  matrix(@Query('on') on?: string) {
    return this.svc.matrix({ on });
  }

  @Get('certificates')
  @RequirePermission('l2.compliance.view')
  async certificates(@Query('all') all?: string) {
    return { certificates: await this.svc.certificates({ includeRevoked: all === '1' }), requirements: await this.svc.requirements(), skus: await this.svc.skus(), actions: GATE_ACTIONS };
  }

  @Post('certificates')
  @RequirePermission('l2.compliance.manage')
  create(@Req() req: AuthedRequest, @Body() body: Parameters<ComplianceService['createCertificate']>[1]) {
    return this.svc.createCertificate(req.user, body);
  }

  @Post('certificates/:id/revoke')
  @RequirePermission('l2.compliance.manage')
  revoke(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: { reason?: string }) {
    return this.svc.revokeCertificate(req.user, id, body);
  }

  @Get('certificates/:id/file')
  @RequirePermission('l2.compliance.view')
  async file(@Param('id', ParseIntPipe) id: number, @Res() res: Response) {
    const f = await this.svc.file(id);
    res.setHeader('Content-Type', f.mime || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="cert"; filename*=UTF-8''${encodeURIComponent(f.fileName)}`);
    res.end(f.content);
  }

  @Get('waivers')
  @RequirePermission('l2.compliance.view')
  waivers(@Query('status') status?: string) {
    return this.svc.waivers({ status: status || undefined });
  }

  @Post('waivers')
  @RequirePermission('l2.compliance.manage')
  requestWaiver(@Req() req: AuthedRequest, @Body() body: { sku: string; action: string; reason: string; validUntil: string }) {
    return this.svc.requestWaiver(req.user, body);
  }

  @Post('waivers/:id/decide')
  @RequirePermission('l2.compliance.waive')
  decide(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: { approve: boolean; note?: string }) {
    return this.svc.decideWaiver(req.user, id, body);
  }

  /** 放行检查：供计划 / 采购 / 发货审批调用，也可在页面上手工检查。 */
  @Post('gate')
  @RequirePermission('l2.compliance.manage')
  gate(@Req() req: AuthedRequest, @Body() body: { skus: string[]; action: string; on?: string; ref?: string }) {
    return this.svc.gate(req.user.username, body);
  }

  @Get('gate/log')
  @RequirePermission('l2.compliance.view')
  gateLog() {
    return this.svc.gateLog();
  }
}
