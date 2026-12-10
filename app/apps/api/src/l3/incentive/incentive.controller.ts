import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthUser, RequirePermission } from '../../platform/identity/permissions';
import { IncentiveService } from './incentive.service';
import { PayoutService } from './payout.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/incentive')
export class IncentiveController {
  constructor(
    private readonly incentive: IncentiveService,
    private readonly payout: PayoutService,
  ) {}

  @Post('runs')
  @RequirePermission('l3.incentive.run')
  compute(@Body() body: { period: string }, @Req() req: AuthedRequest) {
    return this.incentive.compute(body?.period, req.user);
  }

  @Post('runs/:id/confirm')
  @RequirePermission('l3.incentive.confirm')
  confirm(@Param('id', ParseIntPipe) id: number, @Req() req: AuthedRequest) {
    return this.incentive.confirm(id, req.user);
  }

  @Get('runs')
  @RequirePermission('l3.incentive.view')
  runs(@Query('period') period?: string) {
    return this.incentive.runs(period || undefined);
  }

  @Get('results')
  @RequirePermission('l3.incentive.view')
  results(@Req() req: AuthedRequest, @Query('period') period: string, @Query('empNo') empNo?: string, @Query('scheme') scheme?: string) {
    return this.incentive.results(req.user, period, { empNo: empNo || undefined, scheme: scheme || undefined });
  }

  // ───────── 明细下钻 ─────────
  @Get('detail')
  @RequirePermission('l3.incentive.view')
  detail(@Req() req: AuthedRequest, @Query('period') period: string, @Query('empNo') empNo: string) {
    return this.payout.detail(req.user, period, empNo);
  }

  @Get('detail/sales-row')
  @RequirePermission('l3.incentive.view')
  salesRow(@Req() req: AuthedRequest, @Query('period') period: string, @Query('empNo') empNo: string, @Query('rowId', ParseIntPipe) rowId: number) {
    return this.payout.salesRow(req.user, period, empNo, rowId);
  }

  // ───────── 申诉 ─────────
  @Post('results/:id/appeal')
  @RequirePermission('l3.incentive.view')
  appeal(@Param('id', ParseIntPipe) id: number, @Body() body: { reason: string }, @Req() req: AuthedRequest) {
    return this.payout.appeal(req.user, id, body?.reason);
  }

  @Get('appeals')
  @RequirePermission('l3.incentive.run')
  appeals(@Query('period') period: string) {
    return this.payout.appeals(period);
  }

  @Post('appeals/:id/resolve')
  @RequirePermission('l3.incentive.run')
  resolveAppeal(@Param('id', ParseIntPipe) id: number, @Body() body: { accept: boolean; adjustment?: number; note: string }, @Req() req: AuthedRequest) {
    return this.payout.resolveAppeal(req.user, id, body);
  }

  // ───────── 发放批次 ─────────
  @Post('payouts')
  @RequirePermission('l3.incentive.payout')
  createPayout(@Body() body: { period: string }, @Req() req: AuthedRequest) {
    return this.payout.createPayout(body?.period, req.user);
  }

  @Post('payouts/:id/approve')
  @RequirePermission('l3.incentive.payout_approve')
  approvePayout(@Param('id', ParseIntPipe) id: number, @Req() req: AuthedRequest) {
    return this.payout.approvePayout(id, req.user);
  }

  @Post('payouts/:id/paid')
  @RequirePermission('l3.incentive.payout')
  markPaid(@Param('id', ParseIntPipe) id: number, @Req() req: AuthedRequest) {
    return this.payout.markPaid(id, req.user);
  }

  @Post('payouts/:id/cancel')
  @RequirePermission('l3.incentive.payout')
  cancelPayout(@Param('id', ParseIntPipe) id: number, @Req() req: AuthedRequest) {
    return this.payout.cancelPayout(id, req.user);
  }

  @Get('payouts')
  @RequirePermission('l3.incentive.view_all')
  payouts(@Query('period') period?: string) {
    return this.payout.payouts(period || undefined);
  }

  @Get('payouts/:id/lines')
  @RequirePermission('l3.incentive.view_all')
  payoutLines(@Param('id', ParseIntPipe) id: number) {
    return this.payout.lines(id);
  }

  @Get('payouts/:id/export')
  @RequirePermission('l3.incentive.view_all')
  async exportPayout(@Param('id', ParseIntPipe) id: number, @Req() req: AuthedRequest, @Res() res: Response) {
    const { fileName, buffer } = await this.payout.export(id, req.user);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="payout.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    res.send(buffer);
  }
}
