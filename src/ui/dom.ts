type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

/** 建立元素；on 開頭是事件，其餘有對應屬性就設屬性，否則設 attribute */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') e.className = v as string;
    else if (k === 'style') e.style.cssText = v as string;
    else if (k in e && !k.includes('-')) (e as unknown as Props)[k] = v;
    else e.setAttribute(k, String(v));
  }
  e.append(...kids.filter((c): c is Node | string => !!c));
  return e;
}
export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function mmss(s: number): string {
  const r = Math.round(s), hh = Math.floor(r / 3600), m = Math.floor((r % 3600) / 60), q = String(r % 60).padStart(2, '0');
  return hh ? `${hh}:${String(m).padStart(2, '0')}:${q}` : `${m}:${q}`;
}
export function save(name: string, text: string, type = 'text/plain') {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
