import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthUser, RequirePermission } from '../identity/permissions';
import { TicketService } from './ticket.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/tickets')
export class TicketController {
  constructor(private readonly tickets: TicketService) {}

  @Get('types')
  @RequirePermission('platform.ticket.use')
  types() {
    return this.tickets.types();
  }

  @Get('stats')
  @RequirePermission('platform.ticket.use')
  stats(@Req() req: AuthedRequest, @Query('period') period: string) {
    return this.tickets.stats(req.user, period);
  }

  @Get()
  @RequirePermission('platform.ticket.use')
  list(@Req() req: AuthedRequest, @Query('scope') scope?: string, @Query('status') status?: string, @Query('type') type?: string, @Query('period') period?: string) {
    return this.tickets.list(req.user, { scope, status: status || undefined, type: type || undefined, period: period || undefined });
  }

  @Post()
  @RequirePermission('platform.ticket.use')
  create(@Req() req: AuthedRequest, @Body() body: Parameters<TicketService['create']>[1]) {
    return this.tickets.create(req.user, body);
  }

  @Get(':id')
  @RequirePermission('platform.ticket.use')
  detail(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.tickets.detail(req.user, id);
  }

  @Get(':id/deliverables/:did/file')
  @RequirePermission('platform.ticket.use')
  async file(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Param('did', ParseIntPipe) did: number, @Res() res: Response) {
    const f = await this.tickets.file(req.user, id, did);
    res.setHeader('Content-Type', f.mime || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="file"; filename*=UTF-8''${encodeURIComponent(f.fileName)}`);
    res.end(f.content);
  }

  @Post(':id/claim')
  @RequirePermission('platform.ticket.use')
  claim(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.tickets.claim(req.user, id);
  }

  @Post(':id/assign')
  @RequirePermission('platform.ticket.use')
  assign(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: { empNo: string; note?: string }) {
    return this.tickets.assign(req.user, id, body);
  }

  @Post(':id/start')
  @RequirePermission('platform.ticket.use')
  start(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.tickets.start(req.user, id);
  }

  @Post(':id/deliver')
  @RequirePermission('platform.ticket.use')
  deliver(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: Parameters<TicketService['deliver']>[2]) {
    return this.tickets.deliver(req.user, id, body);
  }

  @Post(':id/review')
  @RequirePermission('platform.ticket.use')
  review(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: { accept: boolean; note?: string }) {
    return this.tickets.review(req.user, id, body);
  }

  @Post(':id/cancel')
  @RequirePermission('platform.ticket.use')
  cancel(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: { note?: string }) {
    return this.tickets.cancel(req.user, id, body);
  }
}
