import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { IdentityService } from './identity.service';
import { TOKEN_COOKIE } from './auth.guard';
import { AuthUser, Public, RequirePermission } from './permissions';

@Controller('api/auth')
export class AuthController {
  constructor(private readonly identity: IdentityService) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body() body: { username?: string; password?: string }, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    if (!body?.username || !body?.password) throw new BadRequestException('请输入用户名和密码');
    const { token, user } = await this.identity.login(body.username, body.password, req.ip);
    // Cookie 供 iframe 挂载的工具页鉴权使用；API 调用同时支持 Bearer
    res.cookie(TOKEN_COOKIE, token, { httpOnly: true, sameSite: 'lax', path: '/' });
    return { token, user };
  }

  @Public()
  @Post('logout')
  @HttpCode(200)
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(TOKEN_COOKIE, { path: '/' });
    return { ok: true };
  }

  @Get('me')
  me(@Req() req: Request & { user: AuthUser }) {
    return req.user;
  }
}

@Controller('api/platform/identity')
export class IdentityAdminController {
  constructor(private readonly identity: IdentityService) {}

  @Get('users')
  @RequirePermission('platform.identity.view')
  users() {
    return this.identity.listUsers();
  }

  @Get('roles')
  @RequirePermission('platform.identity.view')
  roles() {
    return this.identity.listRoles();
  }

  /** 直接授予角色（岗位权限包之外的补充授权，如“配置审批人”）。 */
  @Post('users/:username/roles')
  @RequirePermission('platform.identity.edit')
  grant(@Param('username') username: string, @Body() body: { role?: string }, @Req() req: Request & { user: AuthUser }) {
    if (!body?.role) throw new BadRequestException('请指定角色');
    return this.identity.grantRole(username, body.role, req.user);
  }

  @Delete('users/:username/roles/:role')
  @RequirePermission('platform.identity.edit')
  revoke(@Param('username') username: string, @Param('role') role: string, @Req() req: Request & { user: AuthUser }) {
    return this.identity.revokeRole(username, role, req.user);
  }
}
