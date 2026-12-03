/** the coach prose is plain markdown written by our own server — enough for
 * headings / bold / lists / paragraphs without pulling a markdown lib */
export function Md({ md }: { md: string }) {
  const lines = md.split("\n");
  const out: React.ReactNode[] = [];
  let list: string[] = [];
  const flush = (k: number) => {
    if (list.length) {
      out.push(<ul key={`l${k}`} className="list-disc pl-5 space-y-1 my-2">
        {list.map((li, i) => <li key={i}>{inline(li.replace(/^[-*]\s+/, ""))}</li>)}
      </ul>);
      list = [];
    }
  };
  lines.forEach((ln, k) => {
    const t = ln.trim();
    if (/^[-*]\s+/.test(t)) { list.push(t); return; }
    flush(k);
    if (!t) return;
    if (t.startsWith("###")) out.push(<h3 key={k} className="font-semibold mt-4 mb-1">{inline(t.slice(4))}</h3>);
    else if (t.startsWith("##")) out.push(<h2 key={k} className="text-lg font-bold mt-5 mb-2 text-foreground">{inline(t.slice(3))}</h2>);
    else if (t.startsWith("#")) out.push(<h1 key={k} className="text-xl font-bold mt-5 mb-2">{inline(t.slice(2))}</h1>);
    else out.push(<p key={k} className="my-1.5 leading-relaxed">{inline(t)}</p>);
  });
  flush(lines.length);
  return <div className="text-sm">{out}</div>;
}

export function inline(s: string): React.ReactNode {
  const parts = s.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean);
  return parts.map((p, i) =>
    p.startsWith("**") ? <strong key={i}>{p.slice(2, -2)}</strong>
    : p.startsWith("`") ? <code key={i} className="font-mono bg-muted px-1 rounded text-[13px]">{p.slice(1, -1)}</code>
    : p);
}
