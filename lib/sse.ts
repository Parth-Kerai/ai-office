const HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache, no-transform",
  connection: "keep-alive",
};

/** Streams events from a task; closes when the task finishes. A closed tab doesn't stop the task. */
export function sseFromTask<E>(task: (emit: (e: E) => void) => Promise<void>, onFinally?: () => void): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const emit = (e: E) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
        } catch {
          open = false;
        }
      };
      try {
        await task(emit);
      } finally {
        onFinally?.();
        if (open) {
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        }
      }
    },
  });
  return new Response(stream, { headers: HEADERS });
}

/** Long-lived stream fed by a subscription; ends when the browser disconnects. */
export function sseFromSubscription<E>(req: Request, subscribe: (emit: (e: E) => void) => () => void): Response {
  const encoder = new TextEncoder();
  let unsubscribe = () => {};
  let ping: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (text: string) => {
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          cleanup();
        }
      };
      const cleanup = () => {
        unsubscribe();
        if (ping) clearInterval(ping);
      };
      unsubscribe = subscribe((e) => send(`data: ${JSON.stringify(e)}\n\n`));
      ping = setInterval(() => send(": ping\n\n"), 20_000);
      send(": connected\n\n");
      req.signal.addEventListener("abort", () => {
        cleanup();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      });
    },
    cancel() {
      unsubscribe();
      if (ping) clearInterval(ping);
    },
  });
  return new Response(stream, { headers: HEADERS });
}
