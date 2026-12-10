import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DbService } from '../db/db.service';
import { APP_CONFIG, AppConfig } from '../../config';
import { AuditService } from '../audit/audit.service';
import { hashPassword, verifyPassword } from './password';
import { AuthUser } from './permissions';

@Injectable()
export class IdentityService implements OnModuleInit {
  private readonly log = new Logger(IdentityService.name);

  constructor(
    private readonly db: DbService,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** 用户表为空时创建初始超级管理员。 */
  async onModuleInit() {
    const [{ count }] = await this.db.query<{ count: string }>(`SELECT count(*) FROM platform_identity.users`);
    if (Number(count) > 0) return;
    const hash = await hashPassword(this.config.adminPassword);
    await this.db.tx(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO platform_identity.users(username, display_name, password_hash) VALUES ($1, $2, $3) RETURNING id`,
        [this.config.adminUsername, '系统管理员', hash],
      );
      await c.query(`INSERT INTO platform_identity.user_roles(user_id, role_code) VALUES ($1, 'super_admin')`, [rows[0].id]);
    });
    this.log.warn(`已创建初始管理员 ${this.config.adminUsername}，请尽快修改默认密码`);
  }

  async loadUser(userId: string): Promise<AuthUser | null> {
    const rows = await this.db.query<{ id: string; username: string; display_name: string; status: string }>(
      `SELECT id, username, display_name, status FROM platform_identity.users WHERE id = $1`,
      [userId],
    );
    const u = rows[0];
    if (!u || u.status !== 'active') return null;
    // 角色 = 直接授予的角色 ∪ 当前任职岗位的权限包（组织模块公开视图 v_user_position_roles）
    const roles = await this.db.query<{ role_code: string }>(
      `SELECT role_code FROM platform_identity.user_roles WHERE user_id = $1
        UNION SELECT role_code FROM platform_org.v_user_position_roles WHERE user_id = $1
        ORDER BY 1`,
      [u.id],
    );
    const perms = await this.db.query<{ permission_code: string }>(
      `SELECT DISTINCT permission_code FROM platform_identity.role_permissions WHERE role_code = ANY($1) ORDER BY 1`,
      [roles.map((r) => r.role_code)],
    );
    return {
      id: u.id,
      username: u.username,
      displayName: u.display_name,
      roles: roles.map((r) => r.role_code),
      permissions: perms.map((p) => p.permission_code),
    };
  }

  async login(username: string, password: string, ip?: string): Promise<{ token: string; user: AuthUser }> {
    const rows = await this.db.query<{ id: string; password_hash: string; status: string }>(
      `SELECT id, password_hash, status FROM platform_identity.users WHERE username = $1`,
      [username],
    );
    const row = rows[0];
    const ok = row && row.status === 'active' && (await verifyPassword(password, row.password_hash));
    if (!ok) {
      await this.audit.record({ action: 'auth.login_failed', actorName: username, ip });
      throw new UnauthorizedException('用户名或密码错误');
    }
    const user = (await this.loadUser(row.id))!;
    await this.audit.record({ action: 'auth.login', actorId: user.id, actorName: user.username, ip });
    const token = await this.jwt.signAsync({ sub: user.id }, { secret: this.config.jwtSecret, expiresIn: this.config.jwtExpiresInSeconds });
    return { token, user };
  }

  async verifyToken(token: string): Promise<AuthUser | null> {
    try {
      const payload = await this.jwt.verifyAsync<{ sub: string }>(token, { secret: this.config.jwtSecret });
      return this.loadUser(payload.sub);
    } catch {
      return null;
    }
  }

  /** 公开接口：为员工开通账号（组织模块调用）。 */
  async createUser(username: string, displayName: string, password: string): Promise<string> {
    const exists = await this.db.query(`SELECT 1 FROM platform_identity.users WHERE username = $1`, [username]);
    if (exists.length) throw new ConflictException(`用户名已存在：${username}`);
    const rows = await this.db.query<{ id: string }>(
      `INSERT INTO platform_identity.users(username, display_name, password_hash) VALUES ($1, $2, $3) RETURNING id`,
      [username, displayName, await hashPassword(password)],
    );
    return rows[0].id;
  }

  async listUsers() {
    return this.db.query(
      `SELECT u.id, u.username, u.display_name AS "displayName", u.status, u.created_at AS "createdAt",
              coalesce(array_agg(ur.role_code ORDER BY ur.role_code) FILTER (WHERE ur.role_code IS NOT NULL), '{}') AS roles
         FROM platform_identity.users u LEFT JOIN platform_identity.user_roles ur ON ur.user_id = u.id
        GROUP BY u.id ORDER BY u.created_at`,
    );
  }

  async listRoles() {
    return this.db.query(
      `SELECT r.code, r.name, r.description, r.is_system AS "isSystem",
              coalesce(array_agg(rp.permission_code ORDER BY rp.permission_code) FILTER (WHERE rp.permission_code IS NOT NULL), '{}') AS permissions
         FROM platform_identity.roles r LEFT JOIN platform_identity.role_permissions rp ON rp.role_code = r.code
        GROUP BY r.code ORDER BY r.is_system DESC, r.code`,
    );
  }

  async grantRole(username: string, role: string, actor: AuthUser) {
    const [u] = await this.db.query<{ id: string }>(`SELECT id FROM platform_identity.users WHERE username = $1`, [username]);
    if (!u) throw new NotFoundException('用户不存在');
    const [r] = await this.db.query(`SELECT 1 FROM platform_identity.roles WHERE code = $1`, [role]);
    if (!r) throw new BadRequestException(`角色不存在：${role}`);
    if (role === 'super_admin') throw new BadRequestException('超级管理员角色不能在此授予');
    await this.db.query(`INSERT INTO platform_identity.user_roles(user_id, role_code) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [u.id, role]);
    await this.audit.record({ action: 'identity.role_granted', actorId: actor.id, actorName: actor.username, objectType: 'user', objectId: username, detail: { role } });
    return { username, role };
  }

  async revokeRole(username: string, role: string, actor: AuthUser) {
    const [u] = await this.db.query<{ id: string }>(`SELECT id FROM platform_identity.users WHERE username = $1`, [username]);
    if (!u) throw new NotFoundException('用户不存在');
    await this.db.query(`DELETE FROM platform_identity.user_roles WHERE user_id = $1 AND role_code = $2`, [u.id, role]);
    await this.audit.record({ action: 'identity.role_revoked', actorId: actor.id, actorName: actor.username, objectType: 'user', objectId: username, detail: { role } });
    return { username, role };
  }
}
