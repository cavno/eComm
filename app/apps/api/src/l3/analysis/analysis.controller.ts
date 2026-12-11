import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthUser, RequirePermission } from '../../platform/identity/permissions';
import { AnalysisService, Dim, PivotSpec } from './analysis.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/analysis')
export class AnalysisController {
  constructor(private readonly svc: AnalysisService) {}

  /** 可用维度、度量、预置视图、有数据的月份。 */
  @Get('meta')
  @RequirePermission('l3.analysis.view')
  meta() {
    return this.svc.meta();
  }

  @Post('pivot')
  @RequirePermission('l3.analysis.view')
  pivot(@Req() req: AuthedRequest, @Body() spec: PivotSpec) {
    return this.svc.pivot(req.user, spec);
  }

  /** 下钻到销售明细：{ spec, keys: { 维度: 键 } } */
  @Post('detail')
  @RequirePermission('l3.analysis.view')
  detail(@Req() req: AuthedRequest, @Body() b: { spec: PivotSpec; keys: Partial<Record<Dim, string>> }) {
    return this.svc.detail(req.user, b?.spec, b?.keys ?? {});
  }

  @Post('export')
  @RequirePermission('l3.analysis.view')
  async export(@Req() req: AuthedRequest, @Body() b: { spec: PivotSpec; name?: string }, @Res() res: Response) {
    const buf = await this.svc.export(req.user, b?.spec, b?.name);
    const fileName = `${b?.name || '自助分析'}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="analysis.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    res.send(buf);
  }

  @Get('views')
  @RequirePermission('l3.analysis.view')
  views(@Req() req: AuthedRequest) {
    return this.svc.views(req.user);
  }

  @Post('views')
  @RequirePermission('l3.analysis.view')
  saveView(@Req() req: AuthedRequest, @Body() b: { id?: number; name?: string; spec?: PivotSpec; shared?: boolean }) {
    return this.svc.saveView(req.user, b ?? {});
  }

  @Delete('views/:id')
  @RequirePermission('l3.analysis.view')
  deleteView(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.svc.deleteView(req.user, id);
  }
}
