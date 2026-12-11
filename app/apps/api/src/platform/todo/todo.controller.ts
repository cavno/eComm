import { Controller, Get, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../identity/permissions';
import { TodoService } from './todo.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/todos')
export class TodoController {
  constructor(private readonly todos: TodoService) {}

  /** 本人待办（逾期在前，再按截止日）。 */
  @Get()
  @RequirePermission('platform.todo.view')
  mine(@Req() req: AuthedRequest) {
    return this.todos.mine(req.user);
  }

  @Get('count')
  @RequirePermission('platform.todo.view')
  count(@Req() req: AuthedRequest) {
    return this.todos.count(req.user);
  }

  /** 待办阻塞时长（组织度量）。 */
  @Get('stats')
  @RequirePermission('platform.todo.stats')
  stats() {
    return this.todos.stats();
  }
}
