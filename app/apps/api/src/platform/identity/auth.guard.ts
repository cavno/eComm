import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { IdentityService } from './identity.service';
import { AuthUser, hasPermission, PERMISSION_KEY, PUBLIC_KEY } from './permissions';

export const TOKEN_COOKIE = 'ecomm_token';

export function extractToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) return header.slice(7);
  const cookie = req.headers.cookie;
  if (!cookie) return null;
  for (const part of cookie.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === TOKEN_COOKIE) return decodeURIComponent(v.join('='));
  }
  return null;
}

/** 全局守卫：登录校验 + 功能权限校验。默认所有接口需登录。 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly identity: IdentityService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;
    const req = ctx.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const token = extractToken(req);
    const user = token ? await this.identity.verifyToken(token) : null;
    if (!user) throw new UnauthorizedException('请先登录');
    req.user = user;
    const required = this.reflector.getAllAndOverride<string>(PERMISSION_KEY, targets);
    if (required && !hasPermission(user.permissions, required)) throw new ForbiddenException(`缺少权限：${required}`);
    return true;
  }
}
