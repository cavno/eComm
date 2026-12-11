import { getToken } from './api';

/** 读取文件为 base64（不含 data: 前缀），用于 JSON 上传。 */
export const readBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });

/** 带登录令牌下载附件。 */
export async function download(path: string, name: string) {
  const res = await fetch(path, { headers: { Authorization: `Bearer ${getToken() ?? ''}` }, credentials: 'same-origin' });
  if (!res.ok) throw new Error(`下载失败（${res.status}）`);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(await res.blob());
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
