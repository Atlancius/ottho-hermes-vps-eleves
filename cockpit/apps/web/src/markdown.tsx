// Rendu Markdown maison et sûr : uniquement des éléments React (aucun innerHTML),
// donc tout HTML présent dans la source est affiché comme du texte.
// Couvre : titres, paragraphes, listes, citations, blocs de code, règles, gras, italique, code, liens.

import type { ReactNode } from "react";

export type LinkResolver = (href: string, text: ReactNode, key: string) => ReactNode;

function safeExternal(href: string): boolean {
  return /^https?:\/\//i.test(href) || /^mailto:/i.test(href);
}

const defaultLink: LinkResolver = (href, text, key) =>
  safeExternal(href) ? (
    <a key={key} href={href} target="_blank" rel="noopener noreferrer">
      {text}
    </a>
  ) : (
    <span key={key} className="md-link-off" title={href}>
      {text}
    </span>
  );

/** Éléments en ligne : `code`, **gras**, *italique* / _italique_, [lien](url). */
export function inline(src: string, link: LinkResolver = defaultLink, kp = "i"): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*|__[^_]+__)|(\*[^*\s][^*]*\*|_[^_\s][^_]*_)|(\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(src))) {
    if (m.index > last) out.push(src.slice(last, m.index));
    const key = `${kp}-${n++}`;
    if (m[1]) out.push(<code key={key}>{m[1].slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong key={key}>{inline(m[2].slice(2, -2), link, key)}</strong>);
    else if (m[3]) out.push(<em key={key}>{inline(m[3].slice(1, -1), link, key)}</em>);
    else if (m[4]) out.push(link(m[6], inline(m[5], link, key), key));
    last = re.lastIndex;
  }
  if (last < src.length) out.push(src.slice(last));
  return out;
}

export function Markdown({ source, link = defaultLink }: { source: string; link?: LinkResolver }) {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let k = 0;
  const key = () => `b${k++}`;

  // Frontmatter YAML en tête : affiché à part, en texte brut.
  if (lines[0]?.trim() === "---") {
    const end = lines.indexOf("---", 1);
    if (end > 0) {
      blocks.push(
        <details key={key()} className="md-front">
          <summary>Métadonnées</summary>
          <pre className="pre">{lines.slice(1, end).join("\n")}</pre>
        </details>,
      );
      i = end + 1;
    }
  }

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = line.match(/^\s*(```|~~~)(.*)$/);
    if (fence) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) buf.push(lines[i++]);
      i++;
      blocks.push(
        <pre key={key()} className="pre md-code">
          <code>{buf.join("\n")}</code>
        </pre>,
      );
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const level = Math.min(6, h[1].length + 1); // # → h2 : le h1 est le titre de la page
      const Tag = `h${level}` as "h2";
      blocks.push(
        <Tag key={key()} className={`md-h md-h${h[1].length}`}>
          {inline(h[2].replace(/\s+#+\s*$/, ""), link, `h${k}`)}
        </Tag>,
      );
      i++;
      continue;
    }
    if (/^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(line)) {
      blocks.push(<hr key={key()} />);
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ""));
      blocks.push(
        <blockquote key={key()} className="md-quote">
          <Markdown source={buf.join("\n")} link={link} />
        </blockquote>,
      );
      continue;
    }
    const ul = /^(\s*)[-*+]\s+(.*)$/;
    const ol = /^(\s*)\d+[.)]\s+(.*)$/;
    if (ul.test(line) || ol.test(line)) {
      const ordered = ol.test(line) && !ul.test(line);
      const re = ordered ? ol : ul;
      const items: Array<{ depth: number; text: string }> = [];
      while (i < lines.length && (re.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        const m = lines[i].match(re);
        if (m) items.push({ depth: Math.floor(m[1].replace(/\t/g, "  ").length / 2), text: m[2] });
        else items[items.length - 1].text += ` ${lines[i].trim()}`;
        i++;
      }
      const List = ordered ? "ol" : "ul";
      blocks.push(
        <List key={key()} className="md-list">
          {items.map((it, j) => {
            const task = it.text.match(/^\[([ xX])\]\s+(.*)$/);
            return (
              <li key={j} style={it.depth ? { marginLeft: `${it.depth * 1.2}em` } : undefined}>
                {task ? (
                  <>
                    <span aria-hidden="true">{task[1] === " " ? "☐ " : "☑ "}</span>
                    {inline(task[2], link, `l${k}-${j}`)}
                  </>
                ) : (
                  inline(it.text, link, `l${k}-${j}`)
                )}
              </li>
            );
          })}
        </List>,
      );
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) buf.push(lines[i++]);
      const rows = buf.filter((r) => !/^\s*\|[\s:|-]+\|\s*$/.test(r)).map((r) => r.trim().slice(1, -1).split("|").map((c) => c.trim()));
      blocks.push(
        <div key={key()} className="table-wrap card">
          <table className="table">
            <tbody>
              {rows.map((r, j) => (
                <tr key={j}>
                  {r.map((c, x) => (j === 0 ? <th key={x}>{inline(c, link, `t${k}-${j}-${x}`)}</th> : <td key={x}>{inline(c, link, `t${k}-${j}-${x}`)}</td>))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    const buf: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*(```|~~~)|\s*>|\s*[-*+]\s|\s*\d+[.)]\s|\s*\|)/.test(lines[i])) buf.push(lines[i++].trim());
    if (!buf.length) buf.push(lines[i++].trim());
    blocks.push(<p key={key()}>{inline(buf.join(" "), link, `p${k}`)}</p>);
  }
  return <div className="md">{blocks}</div>;
}
