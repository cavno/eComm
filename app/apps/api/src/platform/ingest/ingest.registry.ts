import { Injectable } from '@nestjs/common';
import { Importer } from './importer';

/** 导入器注册表：拥有事实表的模块在初始化时登记自己的导入器。 */
@Injectable()
export class IngestRegistry {
  private readonly importers = new Map<string, Importer>();

  register(importer: Importer) {
    this.importers.set(importer.code, importer);
  }

  get(code: string): Importer | undefined {
    return this.importers.get(code);
  }

  list(): Importer[] {
    return [...this.importers.values()];
  }
}
