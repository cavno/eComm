import { Controller, Get } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { Public } from '../identity/permissions';

@Controller('api/health')
export class HealthController {
  constructor(private readonly db: DbService) {}

  @Public()
  @Get()
  async health() {
    await this.db.query('SELECT 1');
    return { status: 'ok', version: process.env.npm_package_version ?? '0.1.0' };
  }
}
