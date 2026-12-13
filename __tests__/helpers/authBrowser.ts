/** Per-window Web Locks test double for jsdom. Real cross-tab proof is in Chromium, not this helper. */
import { JSDOM as NativeJSDOM } from 'jsdom';
export * from 'jsdom';
export class JSDOM extends NativeJSDOM {
  constructor(...args: ConstructorParameters<typeof NativeJSDOM>) {
    const [html, options = {}] = args;
    super(html, { ...options, beforeParse(win) {
      type Job = { fn: (lock: unknown) => unknown; resolve: (x: unknown) => void; reject: (e: unknown) => void; signal?: AbortSignal; abort?: () => void };
      const states = new Map<string, { held: boolean; queue: Job[] }>();
      const drain = (name: string) => {
        const state = states.get(name)!;
        if (state.held || !state.queue.length) return;
        const job = state.queue.shift()!;
        if (job.abort) job.signal?.removeEventListener('abort', job.abort);
        state.held = true;
        Promise.resolve().then(() => job.fn({ name, mode: 'exclusive' })).then(job.resolve, job.reject).finally(() => { state.held = false; drain(name); });
      };
      Object.defineProperty(win.navigator, 'locks', { configurable: true, value: {
        request(name: string, optionsOrCallback: any, callback?: (lock: unknown) => unknown) {
          const fn = callback || optionsOrCallback;
          const opts = callback ? optionsOrCallback : {};
          let state = states.get(name);
          if (!state) { state = { held: false, queue: [] }; states.set(name, state); }
          if (opts.signal?.aborted) return Promise.reject(new win.DOMException('Lock request aborted', 'AbortError'));
          if (opts.ifAvailable && (state.held || state.queue.length)) return Promise.resolve().then(() => fn(null));
          return new Promise((resolve, reject) => {
            const job: Job = { fn, resolve, reject, signal: opts.signal };
            job.abort = () => { const i = state!.queue.indexOf(job); if (i < 0) return; state!.queue.splice(i, 1); reject(new win.DOMException('Lock request aborted', 'AbortError')); drain(name); };
            opts.signal?.addEventListener('abort', job.abort, { once: true });
            state!.queue.push(job);drain(name);
          });
        },
        query: async () => ({ held: [...states].filter(([,s]) => s.held).map(([name]) => ({name,mode:'exclusive'})), pending: [...states].flatMap(([name,s]) => s.queue.map(() => ({name,mode:'exclusive'}))) }),
      }});
      options.beforeParse?.(win);
    }});
  }
}
