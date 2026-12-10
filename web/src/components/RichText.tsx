"use client";

import { Fragment, type ReactNode } from "react";

/**
 * A deliberately small Markdown subset (paragraphs, lists, **bold**, pipe tables)
 * rendered as React elements: never as HTML, so document or model text can't
 * inject markup into the page.
 */
export function RichText({
  text,
  onCite,
  validCitations,
}: {
  text: string;
  onCite?: (n: number) => void;
  validCitations?: Set<number>;
}) {
  const blocks = text.replace(/\r\n?/g, "\n").split(/\n{2,}/);
  return (
    <div className="space-y-3 leading-relaxed">
      {blocks.map((block, i) => (
        <Block key={i} block={block} onCite={onCite} valid={validCitations} />
      ))}
    </div>
  );
}

function Block({ block, onCite, valid }: { block: string; onCite?: (n: number) => void; valid?: Set<number> }) {
  const lines = block.split("\n").filter((l) => l.trim());
  if (!lines.length) return null;

  if (lines.length >= 2 && lines.every((l) => /^\s*\|.*\|\s*$/.test(l))) {
    const rows = lines
      .filter((l) => !/^\s*\|[\s:|-]+\|\s*$/.test(l))
      .map((l) =>
        l
          .trim()
          .slice(1, -1)
          .split(/(?<!\\)\|/)
          .map((c) => c.trim().replace(/\\\|/g, "|")),
      );
    const [head, ...body] = rows;
    return (
      <div className="overflow-x-auto rounded-md border border-stone-200">
        <table className="min-w-full text-left text-xs">
          <thead className="bg-stone-100">
            <tr>
              {head.map((c, j) => (
                <th key={j} className="px-2 py-1.5 font-semibold text-stone-700">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((r, j) => (
              <tr key={j} className="border-t border-stone-100">
                {r.map((c, k) => (
                  <td key={k} className="px-2 py-1 text-stone-700">
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  const bullet = /^\s*([-*•]|\d+[.)])\s+/;
  if (lines.every((l) => bullet.test(l))) {
    const ordered = /^\s*\d/.test(lines[0]);
    const items = lines.map((l) => l.replace(bullet, ""));
    const ListTag = ordered ? "ol" : "ul";
    return (
      <ListTag className={`${ordered ? "list-decimal" : "list-disc"} space-y-1 pl-5`}>
        {items.map((item, j) => (
          <li key={j}>
            <Inline text={item} onCite={onCite} valid={valid} />
          </li>
        ))}
      </ListTag>
    );
  }

  return (
    <p>
      {lines.map((l, j) => (
        <Fragment key={j}>
          {j > 0 && <br />}
          <Inline text={l.replace(/^#{1,6}\s+/, "")} onCite={onCite} valid={valid} />
        </Fragment>
      ))}
    </p>
  );
}

function Inline({ text, onCite, valid }: { text: string; onCite?: (n: number) => void; valid?: Set<number> }) {
  const parts: ReactNode[] = [];
  const re = /\*\*(.+?)\*\*|\[(\d{1,3})\]/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    if (m[1] !== undefined) {
      parts.push(<strong key={k++}>{m[1]}</strong>);
    } else {
      const n = Number(m[2]);
      if (onCite && (!valid || valid.has(n))) {
        parts.push(
          <button
            key={k++}
            type="button"
            onClick={() => onCite(n)}
            className="mx-0.5 inline-flex h-4 min-w-4 -translate-y-0.5 items-center justify-center rounded bg-teal-100 px-1 align-middle font-mono text-[10px] font-semibold text-teal-900 hover:bg-teal-200"
            aria-label={`Show source ${n}`}
          >
            {n}
          </button>,
        );
      } else {
        parts.push(m[0]);
      }
    }
    last = re.lastIndex;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}
