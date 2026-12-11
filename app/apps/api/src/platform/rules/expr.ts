/**
 * 安全条件表达式（规则引擎 X2）：只接受 JSON 结构，不执行任何代码。
 * 表达式 Expr：数值 | { m: 指标 } | { p: 规则参数 } | { add | sub | mul | div | min | max: [Expr, Expr, …] }
 * 条件 Cond：{ all: Cond[] } | { any: Cond[] } | { not: Cond } | { left: Expr, op: '>' | '>=' | '<' | '<=' | '==' | '!=', right: Expr }
 */
export type Expr = number | { m: string } | { p: string } | { [fn in Fn]?: Expr[] };
export type Cond = { all: Cond[] } | { any: Cond[] } | { not: Cond } | { left: Expr; op: Op; right: Expr };
type Fn = 'add' | 'sub' | 'mul' | 'div' | 'min' | 'max';
type Op = '>' | '>=' | '<' | '<=' | '==' | '!=';
const FNS: Fn[] = ['add', 'sub', 'mul', 'div', 'min', 'max'];
const OPS: Op[] = ['>', '>=', '<', '<=', '==', '!='];
const MAX_DEPTH = 8;

export function validateExpr(e: unknown, metrics: Set<string>, params: Record<string, unknown>, path: string, depth = 0): string[] {
  if (depth > MAX_DEPTH) return [`${path}：嵌套过深`];
  if (typeof e === 'number') return Number.isFinite(e) ? [] : [`${path}：数值无效`];
  if (!e || typeof e !== 'object' || Array.isArray(e)) return [`${path}：应为数值、{ m }、{ p } 或运算`];
  const keys = Object.keys(e);
  if (keys.length !== 1) return [`${path}：每个表达式只能有一个键`];
  const [k] = keys;
  const v = (e as Record<string, unknown>)[k];
  if (k === 'm') return metrics.has(String(v)) ? [] : [`${path}：未知指标 ${String(v)}（可用：${[...metrics].join(' / ')}）`];
  if (k === 'p') return typeof params[String(v)] === 'number' ? [] : [`${path}：规则参数 ${String(v)} 未定义或不是数值`];
  if (!FNS.includes(k as Fn)) return [`${path}：不支持的运算 ${k}`];
  if (!Array.isArray(v) || v.length < 2) return [`${path}：${k} 至少两个参数`];
  return v.flatMap((x, i) => validateExpr(x, metrics, params, `${path}.${k}[${i}]`, depth + 1));
}

export function validateCond(c: unknown, metrics: Set<string>, params: Record<string, unknown>, path = 'when', depth = 0): string[] {
  if (depth > MAX_DEPTH) return [`${path}：嵌套过深`];
  if (!c || typeof c !== 'object' || Array.isArray(c)) return [`${path}：应为条件对象`];
  const o = c as Record<string, unknown>;
  if ('all' in o || 'any' in o) {
    const k = 'all' in o ? 'all' : 'any';
    const list = o[k];
    if (!Array.isArray(list) || !list.length) return [`${path}.${k}：至少一个条件`];
    return list.flatMap((x, i) => validateCond(x, metrics, params, `${path}.${k}[${i}]`, depth + 1));
  }
  if ('not' in o) return validateCond(o.not, metrics, params, `${path}.not`, depth + 1);
  if (!OPS.includes(o.op as Op)) return [`${path}：op 应为 ${OPS.join(' ')}`];
  return [...validateExpr(o.left, metrics, params, `${path}.left`, depth + 1), ...validateExpr(o.right, metrics, params, `${path}.right`, depth + 1)];
}

/** 求值；分母为 0 或缺指标时返回 null，条件视为不满足。 */
export function evalExpr(e: Expr, m: Record<string, number | null>, p: Record<string, unknown>): number | null {
  if (typeof e === 'number') return e;
  if ('m' in e) return m[(e as { m: string }).m] ?? null;
  if ('p' in e) return Number(p[(e as { p: string }).p]);
  const [k, args] = Object.entries(e)[0] as [Fn, Expr[]];
  const xs = args.map((a) => evalExpr(a, m, p));
  if (xs.some((x) => x == null || !Number.isFinite(x))) return null;
  const v = xs as number[];
  switch (k) {
    case 'add': return v.reduce((s, x) => s + x, 0);
    case 'sub': return v.slice(1).reduce((s, x) => s - x, v[0]);
    case 'mul': return v.reduce((s, x) => s * x, 1);
    case 'div': return v.slice(1).some((x) => x === 0) ? null : v.slice(1).reduce((s, x) => s / x, v[0]);
    case 'min': return Math.min(...v);
    case 'max': return Math.max(...v);
  }
  return null;
}

export function evalCond(c: Cond, m: Record<string, number | null>, p: Record<string, unknown>): boolean {
  if ('all' in c) return c.all.every((x) => evalCond(x, m, p));
  if ('any' in c) return c.any.some((x) => evalCond(x, m, p));
  if ('not' in c) return !evalCond(c.not, m, p);
  const l = evalExpr(c.left, m, p);
  const r = evalExpr(c.right, m, p);
  if (l == null || r == null) return false;
  switch (c.op) {
    case '>': return l > r;
    case '>=': return l >= r;
    case '<': return l < r;
    case '<=': return l <= r;
    case '==': return Math.abs(l - r) < 1e-9;
    case '!=': return Math.abs(l - r) >= 1e-9;
  }
  return false;
}

/** 条件的可读文本（页面与审计用）。 */
export function describeCond(c: Cond, p: Record<string, unknown>, names: Record<string, string> = {}): string {
  const ex = (e: Expr): string => {
    if (typeof e === 'number') return String(e);
    if ('m' in e) return names[(e as { m: string }).m] ?? (e as { m: string }).m;
    if ('p' in e) return String(p[(e as { p: string }).p]);
    const [k, args] = Object.entries(e)[0] as [Fn, Expr[]];
    const sym: Record<Fn, string> = { add: ' + ', sub: ' − ', mul: ' × ', div: ' ÷ ', min: ', ', max: ', ' };
    const inner = args.map(ex).join(sym[k]);
    return k === 'min' || k === 'max' ? `${k}(${inner})` : `(${inner})`;
  };
  if ('all' in c) return c.all.map((x) => describeCond(x, p, names)).join(' 且 ');
  if ('any' in c) return `(${c.any.map((x) => describeCond(x, p, names)).join(' 或 ')})`;
  if ('not' in c) return `非(${describeCond(c.not, p, names)})`;
  return `${ex(c.left)} ${c.op} ${ex(c.right)}`;
}
