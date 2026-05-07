import { ChevronLeft, ChevronRight } from 'lucide-react';

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

interface PaginationProps {
  page: number;
  totalPages: number;
  total: number;
  pageSize: number;
  onChange: (p: number) => void;
  onPageSizeChange?: (size: number) => void;
}

export default function Pagination({
  page,
  totalPages,
  total,
  pageSize,
  onChange,
  onPageSizeChange,
}: PaginationProps) {
  if (totalPages <= 1 && total === 0) return null;

  const pages: (number | '...')[] = [];
  if (totalPages <= 7) {
    for (let i = 1; i <= totalPages; i++) pages.push(i);
  } else {
    pages.push(1);
    if (page > 3) pages.push('...');
    for (let i = Math.max(2, page - 1); i <= Math.min(totalPages - 1, page + 1); i++) {
      pages.push(i);
    }
    if (page < totalPages - 2) pages.push('...');
    pages.push(totalPages);
  }

  return (
    <div className="flex items-center justify-between pt-3 border-t border-ink/8 dark:border-nightInk/8">
      {/* 左侧：总条数 + 每页条数选择 */}
      <div className="flex items-center gap-3 text-xs text-ink/50 dark:text-nightInk/50">
        <span className="font-mono">共 {total} 条</span>
        {onPageSizeChange && (
          <div className="flex items-center gap-1.5">
            <span>每页</span>
            <select
              className="h-7 rounded border border-ink/15 dark:border-nightInk/15 bg-transparent px-1.5 text-xs text-ink dark:text-nightInk focus:outline-none focus:ring-1 focus:ring-ink/30 dark:focus:ring-nightInk/30 cursor-pointer"
              value={pageSize}
              onChange={(e) => {
                onPageSizeChange(Number(e.target.value));
              }}
            >
              {PAGE_SIZE_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <span>条</span>
          </div>
        )}
      </div>

      {/* 右侧：页码导航 */}
      <div className="flex items-center gap-1">
        <button
          className="btn-outline !h-7 !w-7 !px-0"
          disabled={page <= 1}
          onClick={() => onChange(page - 1)}
          aria-label="上一页"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
        </button>
        {pages.map((p, i) =>
          p === '...' ? (
            <span key={`e-${i}`} className="w-7 text-center text-ink/30 dark:text-nightInk/30 text-xs">
              …
            </span>
          ) : (
            <button
              key={p}
              className={[
                'btn-outline !h-7 !w-7 !px-0 font-mono text-xs',
                p === page
                  ? '!bg-ink !text-paper dark:!bg-nightInk dark:!text-nightPaper border-transparent'
                  : '',
              ].join(' ')}
              onClick={() => onChange(p as number)}
              disabled={p === page}
            >
              {p}
            </button>
          )
        )}
        <button
          className="btn-outline !h-7 !w-7 !px-0"
          disabled={page >= totalPages}
          onClick={() => onChange(page + 1)}
          aria-label="下一页"
        >
          <ChevronRight className="w-3.5 h-3.5" />
        </button>

        {/* 页码快跳 */}
        <span className="ml-2 text-xs text-ink/40 dark:text-nightInk/40 font-mono">
          {page} / {totalPages}
        </span>
      </div>
    </div>
  );
}
