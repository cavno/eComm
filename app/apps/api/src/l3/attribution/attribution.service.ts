import { Injectable, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../platform/db/db.service';
import { MdmService } from '../../platform/mdm/mdm.service';
import { MetricsRegistry } from '../../platform/metrics/metrics.registry';
import { AttributionEngine, AttributionParams, AttrRow, AttrTarget } from './engine';

@Injectable()
export class AttributionService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly mdm: MdmService,
    private readonly metrics: MetricsRegistry,
  ) {}

  onModuleInit() {
    this.metrics.setAttribution({ personMonths: (rows, targets) => this.personMonths(rows, targets) });
  }

  async ruleSet(): Promise<{ code: string; name: string; params: AttributionParams } | null> {
    const [r] = await this.db.query<{ code: string; name: string; params: AttributionParams }>(
      `SELECT code, name, params FROM l3_attribution.rule_sets WHERE is_default`,
    );
    return r ?? null;
  }

  async engine(): Promise<{ engine: AttributionEngine; ruleSet: string } | null> {
    const rs = await this.ruleSet();
    if (!rs) return null;
    const [launch, owners] = await Promise.all([this.mdm.launchMonths(), this.mdm.parentOwnershipSpans()]);
    return { engine: new AttributionEngine(rs.params, launch, owners), ruleSet: rs.code };
  }

  async personMonths(rows: AttrRow[], targets: AttrTarget[]) {
    const e = await this.engine();
    if (!e) throw new Error('尚未配置默认业绩归属规则集');
    return { ruleSet: e.ruleSet, people: e.engine.personMonths(rows, targets) };
  }
}
