/** 参数字段级差异：返回 [路径, 旧值, 新值]（数组按整体比较）。 */
export function diffParams(a: unknown, b: unknown, path = ''): [string, unknown, unknown][] {
  const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
  if (isObj(a) && isObj(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    return keys.flatMap((k) => diffParams(a[k], b[k], path ? `${path}.${k}` : k));
  }
  return JSON.stringify(a) === JSON.stringify(b) ? [] : [[path || '(root)', a ?? null, b ?? null]];
}
