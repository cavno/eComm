import { Body, Controller, Get, Param, ParseIntPipe, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../../platform/identity/permissions';
import { StrategyMapService } from './strategy-map.service';
import { StrategyService } from './strategy.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/strategy')
export class StrategyController {
  constructor(
    private readonly strategy: StrategyService,
    private readonly strategyMap: StrategyMapService,
  ) {}

  /** 战略地图（BSC 四个层面，指标从各模块实时取数）。 */
  @Get('map')
  @RequirePermission('l3.strategy.view')
  map(@Req() req: AuthedRequest, @Query('period') period?: string) {
    return this.strategyMap.map(req.user, period || undefined);
  }

  /** 库存资金占用对照资源额度（父 ASIN / 事业部）与战略意图财务边界。 */
  @Get('inventory-capital')
  @RequirePermission('l3.strategy.view')
  inventoryCapital(@Query('period') period?: string) {
    return this.strategyMap.inventoryCapital(period || undefined);
  }

  @Get('portfolio')
  @RequirePermission('l3.strategy.view')
  portfolio(@Query('period') period?: string) {
    return this.strategy.portfolio(period || undefined);
  }

  @Get('reviews')
  @RequirePermission('l3.strategy.view')
  reviews() {
    return this.strategy.reviews();
  }

  @Get('reviews/:id')
  @RequirePermission('l3.strategy.view')
  review(@Param('id', ParseIntPipe) id: number) {
    return this.strategy.reviewDetail(id);
  }

  @Post('reviews')
  @RequirePermission('l3.strategy.propose')
  create(@Body() body: { period?: string; note?: string }, @Req() req: AuthedRequest) {
    return this.strategy.createReview(body ?? {}, req.user);
  }

  @Put('reviews/:id/items')
  @RequirePermission('l3.strategy.propose')
  items(@Param('id', ParseIntPipe) id: number, @Body() body: { items: { parentAsin: string; toRole: string; effectiveFrom?: string; reason: string }[] }, @Req() req: AuthedRequest) {
    return this.strategy.setItems(id, body?.items, req.user);
  }

  @Post('reviews/:id/submit')
  @RequirePermission('l3.strategy.propose')
  submit(@Param('id', ParseIntPipe) id: number, @Req() req: AuthedRequest) {
    return this.strategy.submit(id, req.user);
  }

  @Post('reviews/:id/approve')
  @RequirePermission('l3.strategy.approve')
  approve(@Param('id', ParseIntPipe) id: number, @Body() body: { note?: string }, @Req() req: AuthedRequest) {
    return this.strategy.approve(id, req.user, body?.note);
  }

  @Post('reviews/:id/reject')
  @RequirePermission('l3.strategy.approve')
  reject(@Param('id', ParseIntPipe) id: number, @Body() body: { note: string }, @Req() req: AuthedRequest) {
    return this.strategy.reject(id, req.user, body?.note);
  }

  @Post('reviews/:id/publish-targets')
  @RequirePermission('l3.strategy.propose')
  publish(@Param('id', ParseIntPipe) id: number, @Req() req: AuthedRequest) {
    return this.strategy.publishTargets(id, req.user);
  }
}
