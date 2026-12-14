import type { PoolClient } from 'pg';
import { Cell } from './parse';

/**
 * 导入器契约（模块清单的 importers 部分）。
 *
 * 每个导入器由拥有该事实表的模块提供（销售明细属于 L2 sales_fact，年度目标属于 L3 planning），
 * 导入中心只负责解析调度、批次台账、去重策略与回滚。事实表统一带以下台账列：
 *   batch_id · fp（行指纹）· period（YYYY-MM）· scope（隔离范围，如目标版本）· active · superseded_by
 * 并在 (fp) WHERE active 上建唯一索引，保证任一时刻同一指纹只有一行生效。
 */
export interface ParsedRow {
  fp: string;
  period: string;
  scope: string;
  /** 与 Importer.columns 一一对应 */
  values: unknown[];
}

export interface ParseIssues {
  /** 未识别的表头（忽略） */
  unknown: string[];
  /** 未提供的非必填列（按 0 / 空处理） */
  missing: string[];
  badDate: { line: number; raw: string }[];
  badNumber: { line: number; column: string; raw: string }[];
  /** 文件内重复指纹（保留首行） */
  fileDuplicates: number;
  /** 文件内同键多行合并求和（年度目标） */
  merged: number;
  warnings: string[];
}

export interface ParseResult {
  fatal?: string;
  rows: ParsedRow[];
  issues: ParseIssues;
  periods: string[];
  scopes: string[];
}

export interface Importer {
  code: string;
  name: string;
  /** 所属模块（schema） */
  module: string;
  /** 事实表（schema.table） */
  table: string;
  description: string;
  /** 需提供的列（展示给用户） */
  expectedHeaders: string[];
  requiredHeaders: string[];
  /** 事实表业务列，与 ParsedRow.values 顺序一致 */
  columns: string[];
  /** 业务列的中文名（预检样例表头） */
  columnLabels: string[];
  /** 批次标签的含义（如年度目标的“规划版本”） */
  labelMeaning?: string;
  parse(aoa: Cell[][], ctx: { label: string }): ParseResult;
  /**
   * 写入后在同一事务内补充本批次的行（如按主数据 / 成本表补父 ASIN、单位成本）；返回的提示追加到批次警告。
   * 解析本身保持纯函数，需要查库的补充放在这里。
   */
  afterCommit?(c: PoolClient, batchId: number): Promise<string[] | void>;
}

export const emptyIssues = (): ParseIssues => ({ unknown: [], missing: [], badDate: [], badNumber: [], fileDuplicates: 0, merged: 0, warnings: [] });

export type ImportMode = 'merge' | 'replace' | 'isolate';
export const IMPORT_MODES: Record<ImportMode, string> = {
  merge: '合并：只新增指纹不存在的行，重复行跳过（默认）',
  replace: '覆盖：重复行以本次文件为准，旧行标记为被本批次替代',
  isolate: '隔离：本批次覆盖的月份（及版本）内，旧批次的行全部停用，只保留本批次',
};
