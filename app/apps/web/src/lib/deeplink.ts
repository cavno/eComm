/** 待办中心等处的深链接：读取地址栏参数（仅首次进入页面时使用）。 */
export const qp = (name: string) => new URLSearchParams(window.location.search).get(name);

/** 地址栏指定的月份在可选列表中时优先使用，否则取默认值。 */
export const pickPeriod = (list: string[], fallback: string | undefined) => {
  const q = qp('period');
  return q && list.includes(q) ? q : fallback;
};

export const qpId = (name: string) => Number(qp(name)) || null;
