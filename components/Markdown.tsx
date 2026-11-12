"use client";

import { useEffect, useId, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** Renders a Mermaid diagram; falls back to showing the source if it can't be drawn. */
function Mermaid({ code }: { code: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const id = "mmd" + useId().replace(/[^a-zA-Z0-9]/g, "");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const mermaid = (await import("mermaid")).default;
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "neutral" });
        const { svg } = await mermaid.render(id, code);
        if (!cancelled && ref.current) {
          ref.current.innerHTML = svg;
          setError(null);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
        document.getElementById("d" + id)?.remove(); // mermaid leaves an error node behind
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [code, id]);

  if (error) {
    return (
      <div>
        <p className="text-xs text-warn">This diagram couldn&apos;t be drawn (showing its source instead).</p>
        <pre>
          <code>{code}</code>
        </pre>
      </div>
    );
  }
  return <div ref={ref} className="my-3 overflow-x-auto rounded-lg border border-line bg-white p-2 [&_svg]:h-auto [&_svg]:!max-w-none [&_svg]:min-w-[640px]" />;
}

type HastNode = { children?: Array<{ tagName?: string; properties?: { className?: unknown }; children?: Array<{ value?: string }> }> };

export function Markdown({ text, className = "md" }: { text: string; className?: string }) {
  return (
    <div className={className}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre({ node, children }) {
            const code = (node as HastNode | undefined)?.children?.[0];
            const cls = code?.properties?.className;
            if (code?.tagName === "code" && Array.isArray(cls) && cls.includes("language-mermaid")) {
              return <Mermaid code={(code.children ?? []).map((c) => c.value ?? "").join("").trim()} />;
            }
            return <pre>{children}</pre>;
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
