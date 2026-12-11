import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthUser, RequirePermission } from '../../platform/identity/permissions';
import { KeywordsService } from './keywords.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/keywords')
export class KeywordsController {
  constructor(private readonly svc: KeywordsService) {}

  /** 各父 ASIN 选用的规则包。 */
  @Get('packs')
  @RequirePermission('l2.keywords.view')
  packs(@Req() req: AuthedRequest) {
    return this.svc.packAssignments(req.user);
  }

  @Get('runs')
  @RequirePermission('l2.keywords.view')
  runs() {
    return this.svc.runs();
  }

  /** 运行批处理作业（一个自然月的搜索词报告，全部父 ASIN）。 */
  @Post('runs')
  @RequirePermission('l2.keywords.run')
  run(@Req() req: AuthedRequest, @Body() body: { period?: string }) {
    return this.svc.run(req.user, body ?? {});
  }

  @Get('runs/latest')
  @RequirePermission('l2.keywords.view')
  latest(@Req() req: AuthedRequest) {
    return this.svc.runDetail(req.user);
  }

  @Get('runs/:id')
  @RequirePermission('l2.keywords.view')
  detail(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.svc.runDetail(req.user, id);
  }

  @Get('runs/:id/terms')
  @RequirePermission('l2.keywords.view')
  terms(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Query() q: { parent: string; action?: string; intent?: string; status?: string; q?: string; limit?: string; offset?: string },
  ) {
    return this.svc.terms(req.user, id, { ...q, limit: q.limit ? Number(q.limit) : undefined, offset: q.offset ? Number(q.offset) : undefined });
  }

  @Get('runs/:id/tags')
  @RequirePermission('l2.keywords.view')
  tags(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Query('parent') parent: string) {
    return this.svc.tagPivot(req.user, id, parent);
  }

  /** 已通过建议导出亚马逊 Bulk 表（XLSX）。 */
  @Get('runs/:id/bulk')
  @RequirePermission('l2.keywords.decide')
  async bulk(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Query('parent') parent: string | undefined, @Res() res: Response) {
    const { fileName, buffer } = await this.svc.bulk(req.user, id, parent || undefined);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="keywords-bulk.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    res.send(buffer);
  }

  @Post('actions/decide')
  @RequirePermission('l2.keywords.decide')
  decide(@Req() req: AuthedRequest, @Body() body: { ids?: number[]; decision?: string; note?: string }) {
    return this.svc.decide(req.user, body ?? {});
  }
}
