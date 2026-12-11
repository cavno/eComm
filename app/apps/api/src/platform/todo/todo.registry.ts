import { Injectable } from '@nestjs/common';
import { AuthUser, hasPermission } from '../identity/permissions';

/** 一条待办（由业务模块按单据状态派生）。 */
export interface TodoItem {
  /** 单据引用（同一待办类型内唯一），如 config_version:12 */
  ref: string;
  title: string;
  detail?: string;
  /** 前端路由（点击直达办理页面） */
  route: string;
  /** 待办产生时间（单据进入该状态的时间） */
  createdAt: string | Date | null;
  /** 截止日；未给出时按待办类型的 SLA 天数计算 */
  dueAt?: string | Date | null;
}

/** 统计用：一条未完成待办与其承办人（具体员工，或按权限承办的角色名）。 */
export interface OpenTodo {
  createdAt: string | Date | null;
  assigneeEmployeeId?: string | null;
  assigneeLabel: string;
}

export interface TodoContext {
  user: AuthUser;
  /** 当前用户对应的员工（无员工档案的系统账号为 null） */
  employeeId: string | null;
  has(permission: string): boolean;
  /** 本人数据范围内的员工；null 表示全部 */
  visibleEmployees: Set<string> | null;
}

/**
 * 待办类型（模块清单的 todos 部分）。由拥有单据的模块登记：
 * mine 返回当前用户要办的事；open / completed 供“待办阻塞时长”统计。
 */
export interface TodoProvider {
  kind: string;
  name: string;
  module: string;
  /** 默认办理时限（天），用于未给出截止日的待办 */
  slaDays: number;
  mine(ctx: TodoContext): Promise<TodoItem[]>;
  open(): Promise<OpenTodo[]>;
  /** 近期已办结的同类待办（产生 → 办结），计算平均办理时长 */
  completed?(since: string): Promise<{ startedAt: string | Date; endedAt: string | Date }[]>;
}

@Injectable()
export class TodoRegistry {
  private readonly providers = new Map<string, TodoProvider>();

  register(...ps: TodoProvider[]) {
    for (const p of ps) this.providers.set(p.kind, p);
  }

  list(): TodoProvider[] {
    return [...this.providers.values()];
  }
}

export const can = (user: AuthUser, permission: string) => hasPermission(user.permissions, permission);
