import { BadRequestException, Controller, Get, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../../platform/identity/permissions';
import { CsService } from './cs.service';
import { ReviewService } from './review.service';

type AuthedRequest = Request & { user: AuthUser };

const period = (p?: string) => {
  if (!/^\d{4}-\d{2}$/.test(p ?? '')) throw new BadRequestException('period 应为 YYYY-MM');
  return p!;
};

@Controller('api/cs')
export class CsController {
  constructor(
    private readonly svc: CsService,
    private readonly reviews: ReviewService,
  ) {}

  /** Review 主题：按父 ASIN × 站点（数据范围内），含近 6 个月趋势与负面主题上升标记。 */
  @Get('reviews')
  @RequirePermission('l2.cs.view')
  reviewList(@Req() req: AuthedRequest, @Query('parent') parent?: string, @Query('marketplace') marketplace?: string) {
    return this.reviews.list(req.user, { parent: parent || undefined, marketplace: marketplace || undefined });
  }

  /** 有数据的月份与店铺。 */
  @Get('meta')
  @RequirePermission('l2.cs.view')
  async meta() {
    const [periods, shops, settings] = await Promise.all([this.svc.periods(), this.svc.shops(), this.svc.settings()]);
    return { periods, shops, settings: { source: settings.source, ...settings.params } };
  }

  /** 店铺 × 月总览：Feedback、退货、账户健康、回复时效。 */
  @Get('overview')
  @RequirePermission('l2.cs.view')
  overview(@Query('period') p: string) {
    return this.svc.overview(period(p));
  }

  @Get('feedback')
  @RequirePermission('l2.cs.view')
  feedback(@Query() q: { shop?: string; period?: string; status?: string; limit?: string; offset?: string }) {
    return this.svc.feedbackList(q);
  }

  /** 退货按父 ASIN（对照销量）与原因分布。 */
  @Get('returns/parents')
  @RequirePermission('l2.cs.view')
  returnsByParent(@Query('period') p: string, @Query('shop') shop?: string) {
    return this.svc.returnsByParent(period(p), shop || undefined);
  }

  @Get('returns/reasons')
  @RequirePermission('l2.cs.view')
  returnReasons(@Query('period') p: string, @Query('shop') shop?: string) {
    return this.svc.returnReasons(period(p), shop || undefined);
  }

  @Get('returns')
  @RequirePermission('l2.cs.view')
  returns(@Query() q: { shop?: string; period?: string; parent?: string; aToZ?: string; limit?: string; offset?: string }) {
    return this.svc.returnList(q);
  }

  /** 账户健康快照趋势；带 snap 时返回该快照的全部原始指标。 */
  @Get('health')
  @RequirePermission('l2.cs.view')
  health(@Query('shop') shop?: string, @Query('snap') snap?: string) {
    if (snap) {
      if (!shop) throw new BadRequestException('查看快照明细需指定 shop');
      return this.svc.healthDetail(shop, snap);
    }
    return this.svc.healthHistory(shop || undefined);
  }

  /** 「客服」专项指标预览（按人，考核单生成时同样取这份数）。 */
  @Get('kpi')
  @RequirePermission('l2.cs.view')
  async kpi(@Query('period') p: string) {
    return { period: period(p), rows: await this.svc.kpiPreview(period(p)) };
  }
}
