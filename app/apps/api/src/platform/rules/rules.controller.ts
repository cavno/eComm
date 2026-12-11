import { Body, Controller, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../identity/permissions';
import { RulesService } from './rules.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/rules')
export class RulesController {
  constructor(private readonly rules: RulesService) {}

  @Get('hypotheses')
  @RequirePermission('platform.rules.view')
  hypotheses() {
    return this.rules.hypotheses();
  }

  @Get('hypotheses/:code')
  @RequirePermission('platform.rules.view')
  hypothesis(@Param('code') code: string) {
    return this.rules.hypothesis(code);
  }

  @Put('hypotheses/:code')
  @RequirePermission('platform.rules.hypothesis')
  updateHypothesis(@Req() req: AuthedRequest, @Param('code') code: string, @Body() body: Parameters<RulesService['updateHypothesis']>[2]) {
    return this.rules.updateHypothesis(req.user, code, body);
  }

  @Post('hypotheses/:code/tests')
  @RequirePermission('platform.rules.hypothesis')
  recordTest(@Req() req: AuthedRequest, @Param('code') code: string, @Body() body: Parameters<RulesService['recordTest']>[2]) {
    return this.rules.recordTest(req.user, code, body);
  }

  @Get('subjects')
  @RequirePermission('platform.rules.view')
  subjects() {
    return this.rules.subjects();
  }

  @Get('sets')
  @RequirePermission('platform.rules.view')
  sets(@Query('on') on?: string) {
    return this.rules.sets(on);
  }

  @Post('run')
  @RequirePermission('platform.rules.run')
  run(@Req() req: AuthedRequest, @Body() body: { asOf: string; setCode?: string }) {
    return this.rules.run(req.user, body);
  }

  @Get('runs')
  @RequirePermission('platform.rules.view')
  runs(@Query('set') set?: string) {
    return this.rules.runs(set);
  }

  @Get('hits')
  @RequirePermission('platform.rules.view')
  hits(@Req() req: AuthedRequest, @Query('run') run?: string, @Query('status') status?: string, @Query('rule') rule?: string, @Query('grp') grp?: string) {
    return this.rules.hits(req.user, { runId: run && /^\d+$/.test(run) ? Number(run) : undefined, status, ruleCode: rule, grp });
  }

  @Post('hits/review')
  @RequirePermission('platform.rules.review')
  review(@Req() req: AuthedRequest, @Body() body: { ids: number[]; accept: boolean; note?: string }) {
    return this.rules.review(req.user, body.ids, body);
  }

  @Post('hits/adopt')
  @RequirePermission('platform.rules.adopt')
  adopt(@Req() req: AuthedRequest, @Body() body: { ids: number[]; executed: boolean; note?: string }) {
    return this.rules.adopt(req.user, body.ids, body);
  }

  @Get('evaluation')
  @RequirePermission('platform.rules.view')
  evaluation(@Query('set') set?: string) {
    return this.rules.evaluation(set);
  }
}
