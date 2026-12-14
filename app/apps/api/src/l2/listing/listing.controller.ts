import { Controller, Get, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../../platform/identity/permissions';
import { ListingService } from './listing.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/listing')
export class ListingController {
  constructor(private readonly svc: ListingService) {}

  /** Listing 变更日志（数据范围内）：区间默认最近 30 天，可按店铺、父 ASIN、字段、标记筛选。 */
  @Get('changes')
  @RequirePermission('l2.listing.view')
  changes(
    @Req() req: AuthedRequest,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('shop') shop?: string,
    @Query('parent') parent?: string,
    @Query('field') field?: string,
    @Query('flag') flag?: string,
  ) {
    const o = (x?: string) => x || undefined;
    return this.svc.changes(req.user, { from: o(from), to: o(to), shop: o(shop), parent: o(parent), field: o(field), flag: o(flag) });
  }
}
