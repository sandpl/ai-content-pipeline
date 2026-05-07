import axios from 'axios';

export const apiClient = axios.create({
  baseURL: '/api',
  timeout: 120_000, // 同步任务可能耗时
});

export type ApiError = {
  message: string;
  status?: number;
  detail?: unknown;
};

function normalizeErrorMessage(input: unknown): string {
  if (typeof input === 'string' && input.trim()) {
    return input;
  }
  if (Array.isArray(input)) {
    return input.map((item) => normalizeErrorMessage(item)).filter(Boolean).join('；') || '未知错误';
  }
  if (input && typeof input === 'object') {
    const record = input as Record<string, unknown>;
    if (typeof record.msg === 'string' && record.msg.trim()) {
      return record.msg;
    }
    try {
      return JSON.stringify(input);
    } catch {
      return '未知错误';
    }
  }
  return '未知错误';
}

apiClient.interceptors.response.use(
  (res) => res,
  (err) => {
    const payload: ApiError = {
      message: normalizeErrorMessage(
        err?.response?.data?.detail ||
        err?.response?.data?.message ||
        err?.message,
      ),
      status: err?.response?.status,
      detail: err?.response?.data,
    };
    return Promise.reject(payload);
  },
);
