import clsx from 'clsx';

// 根据分组名稳定哈希出一个色相，用作 tag 颜色
export function groupColor(name?: string | null): { bg: string; fg: string } {
  if (!name) return { bg: 'rgba(26,24,20,0.08)', fg: '#1A1814' };
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  const hue = hash % 360;
  return {
    bg: `hsl(${hue}, 40%, 90%)`,
    fg: `hsl(${hue}, 55%, 30%)`,
  };
}

export const cn = clsx;
