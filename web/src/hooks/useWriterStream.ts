import { useCallback, useRef, useState } from 'react';

// --------------- Types ---------------

export type WriterStreamRequest = {
  mode: 'tweets' | 'thread' | 'article';
  topics: unknown[];
  count?: number;
  agent_id?: string | null;
  model?: string | null;
  reasoning?: string | null;
  skill_id?: string | null;
  conversation?: Array<{ role: 'user' | 'assistant'; content: string }>;
  user_message?: string | null;
  latest_result?: Record<string, unknown> | null;
  latest_text?: string | null;
  response_mode?: 'chat' | 'structured';
};

export type WriterEvent =
  | { type: 'start'; agentId: string; bin: string; mode: string; streamFormat?: string }
  | { type: 'status'; label: string; detail?: string }
  | { type: 'text_delta'; delta: string }
  | { type: 'tool_use'; id: string; name: string; command?: string }
  | { type: 'tool_result'; id: string; output: string; isError: boolean; truncated?: boolean }
  | { type: 'usage'; inputTokens?: number; outputTokens?: number; costUsd?: number; durationMs?: number }
  | { type: 'result'; resultType: string; data: unknown }
  | { type: 'error'; message: string }
  | { type: 'end'; status: string; exitCode: number | null };

export type StreamState = 'idle' | 'connecting' | 'streaming' | 'parsing' | 'done' | 'error';

// --------------- SSE frame parser ---------------

type ParsedSseFrame =
  | { kind: 'event'; event: string; data: Record<string, unknown>; id?: string }
  | { kind: 'comment'; comment: string }
  | { kind: 'empty' };

function parseSseFrame(frame: string): ParsedSseFrame | null {
  const lines = frame.split('\n');
  const comments: string[] = [];
  let event = 'message';
  let id: string | undefined;
  const dataLines: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line.startsWith(':')) {
      comments.push(line.slice(1).trimStart());
    } else if (line.startsWith('event: ')) {
      event = line.slice(7).trim();
    } else if (line.startsWith('id: ')) {
      id = line.slice(4).trim();
    } else if (line.startsWith('data: ')) {
      dataLines.push(line.slice(6));
    }
  }

  if (dataLines.length === 0) {
    if (comments.length > 0) {
      return { kind: 'comment', comment: comments.join('\n') };
    }
    return { kind: 'empty' };
  }

  try {
    return { kind: 'event', event, data: JSON.parse(dataLines.join('\n')), ...(id ? { id } : {}) };
  } catch {
    return null;
  }
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function toWriterEvent(event: string, json: Record<string, unknown>): WriterEvent | null {
  switch (event) {
    case 'start':
      return {
        type: 'start',
        agentId: String(json.agent_id ?? ''),
        bin: String(json.bin ?? ''),
        mode: String(json.mode ?? ''),
        streamFormat: typeof json.stream_format === 'string' ? json.stream_format : undefined,
      };
    case 'status':
      return {
        type: 'status',
        label: String(json.label ?? ''),
        detail:
          typeof json.model === 'string'
            ? json.model
            : typeof json.detail === 'string'
              ? json.detail
              : undefined,
      };
    case 'text_delta':
      return { type: 'text_delta', delta: String(json.delta ?? '') };
    case 'tool_use':
      return {
        type: 'tool_use',
        id: String(json.id ?? ''),
        name: String(json.name ?? ''),
        command: typeof json.command === 'string' ? json.command : undefined,
      };
    case 'tool_result':
      return {
        type: 'tool_result',
        id: String(json.id ?? ''),
        output: String(json.output ?? ''),
        isError: Boolean(json.is_error),
        truncated: Boolean(json.truncated),
      };
    case 'usage':
      return {
        type: 'usage',
        inputTokens: asNumber(json.input_tokens),
        outputTokens: asNumber(json.output_tokens),
        costUsd: asNumber(json.cost_usd),
        durationMs: asNumber(json.duration_ms),
      };
    case 'result':
      return { type: 'result', resultType: String(json.type ?? ''), data: json.data ?? null };
    case 'error':
      return { type: 'error', message: String(json.message ?? '未知错误') };
    case 'end':
      return {
        type: 'end',
        status: String(json.status ?? ''),
        exitCode: typeof json.exit_code === 'number' ? json.exit_code : null,
      };
    default:
      return null;
  }
}

// --------------- Hook ---------------

export function useWriterStream() {
  const [state, setState] = useState<StreamState>('idle');
  const [events, setEvents] = useState<WriterEvent[]>([]);
  const [textBuffer, setTextBuffer] = useState('');
  const [result, setResult] = useState<{ type: string; data: unknown } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const reset = useCallback(() => {
    setEvents([]);
    setTextBuffer('');
    setResult(null);
    setError(null);
  }, []);

  const abort = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setState((prev) => (prev === 'idle' || prev === 'done' || prev === 'error' ? prev : 'idle'));
  }, []);

  const pushEvent = useCallback((ev: WriterEvent) => {
    setEvents((prev) => [...prev, ev]);
  }, []);

  const startStream = useCallback(
    async (body: WriterStreamRequest) => {
      // abort any previous stream
      abortRef.current?.abort();

      reset();
      const controller = new AbortController();
      abortRef.current = controller;

      setState('connecting');

      try {
        const res = await fetch('/api/writer/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        if (!res.ok) {
          const text = await res.text().catch(() => '');
          let msg = `HTTP ${res.status}`;
          try {
            const json = JSON.parse(text);
            msg = json.detail || json.message || msg;
          } catch {
            if (text) msg = text;
          }
          const errEv: WriterEvent = { type: 'error', message: msg };
          pushEvent(errEv);
          setError(msg);
          setState('error');
          return;
        }

        setState('streaming');

        const reader = res.body?.getReader();
        if (!reader) {
          const errEv: WriterEvent = { type: 'error', message: '浏览器不支持流式读取' };
          pushEvent(errEv);
          setError(errEv.message);
          setState('error');
          return;
        }

        const decoder = new TextDecoder();
        let buffer = '';

        // eslint-disable-next-line no-constant-condition
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });

          let idx: number;
          while ((idx = buffer.indexOf('\n\n')) !== -1) {
            const frame = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            const parsed = parseSseFrame(frame);
            if (!parsed || parsed.kind !== 'event') continue;

            const ev = toWriterEvent(parsed.event, parsed.data);
            if (!ev) continue;

            pushEvent(ev);

            switch (ev.type) {
              case 'text_delta':
                setTextBuffer((prev) => prev + ev.delta);
                break;
              case 'status':
                if (ev.label === 'parsing') {
                  setState('parsing');
                } else if (ev.label) {
                  setState((prev) => (prev === 'connecting' ? 'streaming' : prev));
                }
                break;
              case 'result':
                setResult({ type: ev.resultType, data: ev.data });
                break;
              case 'error':
                setError(ev.message);
                setState('error');
                break;
              case 'end':
                setState(ev.status === 'succeeded' ? 'done' : 'error');
                break;
            }
          }
        }

        // Process remaining buffer
        if (buffer.trim()) {
          const parsed = parseSseFrame(buffer);
          if (parsed && parsed.kind === 'event') {
            const ev = toWriterEvent(parsed.event, parsed.data);
            if (ev) {
              pushEvent(ev);
              if (ev.type === 'text_delta') setTextBuffer((prev) => prev + ev.delta);
              if (ev.type === 'result') setResult({ type: ev.resultType, data: ev.data });
              if (ev.type === 'error') {
                setError(ev.message);
                setState('error');
              }
              if (ev.type === 'end') setState(ev.status === 'succeeded' ? 'done' : 'error');
            }
          }
        }

        // If we finished reading without an explicit end event, mark done
        setState((prev) => (prev === 'streaming' || prev === 'parsing' ? 'done' : prev));
      } catch (err: unknown) {
        if (controller.signal.aborted) {
          setState('idle');
          return;
        }
        const msg = err instanceof Error ? err.message : '网络错误';
        const errEv: WriterEvent = { type: 'error', message: msg };
        pushEvent(errEv);
        setError(msg);
        setState('error');
      } finally {
        abortRef.current = null;
      }
    },
    [reset, pushEvent],
  );

  return { state, events, textBuffer, result, error, startStream, abort };
}
