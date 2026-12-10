import { SetMetadata } from '@nestjs/common';

export const PERMISSION_KEY = 'ecomm:permission';
export const PUBLIC_KEY = 'ecomm:public';

/** 声明接口所需的功能权限（菜单 → 页面 → 按钮 → API 四级中的 API 级）。 */
export const RequirePermission = (code: string) => SetMetadata(PERMISSION_KEY, code);
/** 无需登录的接口。 */
export const Public = () => SetMetadata(PUBLIC_KEY, true);

export function hasPermission(granted: string[], required: string): boolean {
  return granted.includes('*') || granted.includes(required);
}

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  roles: string[];
  permissions: string[];
}
