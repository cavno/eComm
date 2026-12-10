import { Body, Controller, Get, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../identity/permissions';
import { HandoverInput, MdmService, OwnershipInput } from './mdm.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/mdm')
export class MdmController {
  constructor(private readonly mdm: MdmService) {}

  @Get('shops')
  @RequirePermission('platform.mdm.view')
  shops() {
    return this.mdm.shops();
  }

  /** 父 ASIN 与当日负责人；按数据范围过滤。 */
  @Get('parent-asins')
  @RequirePermission('platform.mdm.view')
  parentAsins(@Req() req: AuthedRequest, @Query('on') on?: string) {
    return this.mdm.parentAsins(req.user, on);
  }

  @Get('listings')
  @RequirePermission('platform.mdm.view')
  listings(@Query('parentAsin') parentAsin?: string) {
    return this.mdm.listings(parentAsin || undefined);
  }

  @Get('ownership-roles')
  @RequirePermission('platform.mdm.view')
  roles() {
    return this.mdm.roles();
  }

  @Get('ownerships')
  @RequirePermission('platform.mdm.view')
  ownerships(@Query('objectType') objectType = 'parent_asin', @Query('objectId') objectId = '') {
    return this.mdm.ownerships(objectType, objectId);
  }

  @Post('ownerships')
  @RequirePermission('platform.mdm.ownership.edit')
  create(@Body() body: OwnershipInput, @Req() req: AuthedRequest) {
    return this.mdm.createOwnership({ ...body, ratio: Number(body.ratio) }, req.user);
  }

  @Post('ownerships/handover')
  @RequirePermission('platform.mdm.ownership.edit')
  handover(@Body() body: HandoverInput, @Req() req: AuthedRequest) {
    return this.mdm.handover(body, req.user);
  }
}
