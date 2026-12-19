import { Body, Controller, Get, Param, ParseIntPipe, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthUser, RequirePermission } from '../../platform/identity/permissions';
import { DiligenceService } from './diligence.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/diligence')
export class DiligenceController {
  constructor(private readonly svc: DiligenceService) {}

  /** 页面选项：事业部、品类与姿态、本季度开发名额、记分卡版本。 */
  @Get('options')
  @RequirePermission('l2.diligence.view')
  options(@Req() req: AuthedRequest) {
    return this.svc.options(req.user);
  }

  /** 尽调档案（横评列表）：本人负责的 + 数据范围覆盖目标事业部的。 */
  @Get('dossiers')
  @RequirePermission('l2.diligence.view')
  list(@Req() req: AuthedRequest, @Query('status') status?: string, @Query('category') category?: string, @Query('bu') bu?: string) {
    return this.svc.list(req.user, { status, category, bu });
  }

  @Get('dossiers.xlsx')
  @RequirePermission('l2.diligence.view')
  async export(@Req() req: AuthedRequest, @Res() res: Response, @Query('status') status?: string, @Query('category') category?: string, @Query('bu') bu?: string) {
    const { fileName, buffer } = await this.svc.exportXlsx(req.user, { status, category, bu });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="diligence.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    res.send(buffer);
  }

  @Get('dossiers/:id')
  @RequirePermission('l2.diligence.view')
  detail(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.svc.detail(req.user, id);
  }

  /** 试算（不保存）。 */
  @Post('preview')
  @RequirePermission('l2.diligence.view')
  preview(@Body() body: { inputs?: unknown; marketplace?: string; category?: string }) {
    return this.svc.preview(body ?? {});
  }

  /** 同品类 / 指定父 ASIN 的单件经济与广告效率参照（按汇率折成尽调币种）。 */
  @Get('reference')
  @RequirePermission('l2.diligence.manage')
  reference(@Req() req: AuthedRequest, @Query('category') category?: string, @Query('parent') parent?: string, @Query('marketplace') marketplace?: string) {
    return this.svc.reference(req.user, { category, parent, marketplace });
  }

  @Post('dossiers')
  @RequirePermission('l2.diligence.manage')
  create(@Req() req: AuthedRequest, @Body() body: Parameters<DiligenceService['create']>[1]) {
    return this.svc.create(req.user, body ?? {});
  }

  @Put('dossiers/:id')
  @RequirePermission('l2.diligence.manage')
  update(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: Parameters<DiligenceService['update']>[2]) {
    return this.svc.update(req.user, id, body ?? {});
  }

  @Post('dossiers/:id/submit')
  @RequirePermission('l2.diligence.manage')
  submit(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.svc.submit(req.user, id);
  }

  @Post('dossiers/:id/reopen')
  @RequirePermission('l2.diligence.manage')
  reopen(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.svc.reopen(req.user, id);
  }

  @Post('dossiers/:id/abandon')
  @RequirePermission('l2.diligence.manage')
  abandon(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: { reason?: string }) {
    return this.svc.abandon(req.user, id, body ?? {});
  }

  @Post('dossiers/:id/decide')
  @RequirePermission('l2.diligence.decide')
  decide(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: { decision?: string; note?: string }) {
    return this.svc.decide(req.user, id, body ?? {});
  }

  /** 立项后生成新品发射项目（判决书参数带入 l2.lifecycle）。 */
  @Post('dossiers/:id/launch')
  @RequirePermission('l2.diligence.view')
  launch(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: Parameters<DiligenceService['launch']>[2]) {
    return this.svc.launch(req.user, id, body ?? {});
  }
}
