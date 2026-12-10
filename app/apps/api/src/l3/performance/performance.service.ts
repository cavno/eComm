import { Injectable, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../platform/db/db.service';
import { IngestRegistry } from '../../platform/ingest/ingest.registry';
import { gradesImporter } from './grades.importer';

@Injectable()
export class PerformanceService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly ingest: IngestRegistry,
  ) {}

  onModuleInit() {
    this.ingest.register(gradesImporter);
  }

  /** 某期间的绩效等级：工号 → 等级。 */
  async grades(period: string): Promise<Map<string, string>> {
    const rows = await this.db.query<{ empNo: string; grade: string }>(
      `SELECT emp_no AS "empNo", grade FROM l3_performance.grades WHERE active AND period = $1`,
      [period],
    );
    return new Map(rows.map((r) => [r.empNo, r.grade]));
  }
}
