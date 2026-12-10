import { Controller, ForbiddenException, Get, Inject, NotFoundException, Param, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { existsSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { APP_CONFIG, AppConfig } from '../../config';
import { AuditService } from '../audit/audit.service';
import { AuthUser, hasPermission } from '../identity/permissions';
import { RegistryService } from '../registry/registry.service';

/**
 * 迁移三步法第 ① 步「直接挂载」：原 HTML 工具原样挂入平台壳，统一登录与权限。
 * 只有在注册表中登记为 tool 的目录才可访问，并防止路径穿越。
 */
@Controller('toolfiles')
export class ToolsController {
  constructor(
    private readonly registry: RegistryService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get(':code{/*path}')
  async serve(@Param('code') code: string, @Param('path') path: string[] | undefined, @Req() req: Request & { user: AuthUser }, @Res() res: Response) {
    // 无尾斜杠时重定向，保证工具页内的相对路径资源能正确解析
    if (!path?.length && !req.path.endsWith('/')) return res.redirect(302, `/toolfiles/${encodeURIComponent(code)}/`);
    const tool = await this.registry.findTool(code);
    if (!tool) throw new NotFoundException('工具未注册');
    if (!hasPermission(req.user.permissions, tool.permission)) throw new ForbiddenException(`缺少权限：${tool.permission}`);
    const base = resolve(this.config.toolsDir, tool.toolPath);
    const rel = (path ?? []).join('/') || 'index.html';
    const file = resolve(base, rel);
    if (file !== base && !file.startsWith(base + sep)) throw new ForbiddenException('非法路径');
    if (!existsSync(file) || !statSync(file).isFile()) throw new NotFoundException('文件不存在');
    if (rel === 'index.html') {
      await this.audit.record({ action: 'tool.open', actorId: req.user.id, actorName: req.user.username, objectType: 'tool', objectId: code });
    }
    res.sendFile(file);
  }
}
