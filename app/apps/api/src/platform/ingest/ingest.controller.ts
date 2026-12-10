import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../identity/permissions';
import { IngestService, UploadInput } from './ingest.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/ingest')
export class IngestController {
  constructor(private readonly ingest: IngestService) {}

  @Get('importers')
  @RequirePermission('platform.ingest.view')
  importers() {
    return this.ingest.importers();
  }

  /** 预检：解析与校验，返回问题清单与重复情况，不写入。 */
  @Post('preview')
  @RequirePermission('platform.ingest.import')
  preview(@Body() body: UploadInput) {
    return this.ingest.preview(body);
  }

  @Post('batches')
  @RequirePermission('platform.ingest.import')
  commit(@Body() body: UploadInput, @Req() req: AuthedRequest) {
    return this.ingest.commit(body, req.user);
  }

  @Get('batches')
  @RequirePermission('platform.ingest.view')
  batches(@Query('importer') importer?: string) {
    return this.ingest.batches(importer || undefined);
  }

  @Post('batches/:id/rollback')
  @RequirePermission('platform.ingest.import')
  rollback(@Param('id', ParseIntPipe) id: number, @Req() req: AuthedRequest) {
    return this.ingest.rollback(id, req.user);
  }
}
