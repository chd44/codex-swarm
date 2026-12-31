// Shared by the mail router and the browser's classic scripts.
function swarmVisibleLines(text, keepPosition = false) {
  if(typeof text!=='string')return [];
  const lines = [];
  let paragraph = [];
  let first = 0;
  let fence;

  function scanParagraph() {
    if (!paragraph.length) return;
    const source = paragraph.join('\n');
    // A code span closes only on a run of exactly as many backticks, even across lines.
    const ticks = [...source.matchAll(/`+/g)];
    const nextByWidth = new Map();
    const closing = new Map();
    for (let i = ticks.length - 1; i >= 0; i--) {
      const width = ticks[i][0].length;
      if (nextByWidth.has(width)) closing.set(i, nextByWidth.get(width));
      nextByWidth.set(width, i);
    }
    const parts = [];
    let start = 0;
    for (let i = 0; i < ticks.length; i++) {
      if (!closing.has(i)) continue;
      const open = ticks[i].index;
      let escape = open;
      while (escape > 0 && source[escape-1] === '\\') escape--;
      if ((open - escape) % 2) continue;
      i = closing.get(i);
      const end = ticks[i].index + ticks[i][0].length;
      parts.push(source.slice(start, open), source.slice(open, end).replace(/[^\n]/g, ' '));
      start = end;
    }
    parts.push(source.slice(start));
    const visible = parts.join('').split('\n');
    for (const [i,line] of visible.entries()) {
      const original = paragraph[i];
      const offset = original.length - original.trimStart().length;
      lines.push({index:first+i, visible:keepPosition ? line.slice(offset) : line.trim(), raw:original.trim()});
    }
    paragraph = [];
  }

  for (const [index,line] of text.split(/\r\n?|\n/).entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length &&
          /^[ \t]*$/.test(marker[2])) fence = undefined;
      continue;
    }
    if (marker && (marker[1][0] === '~' || !marker[2].includes('`'))) {
      scanParagraph();
      fence = marker[1];
    } else if (!line.trim() || /^\s*>/.test(line)) {
      scanParagraph();
    } else {
      if(!paragraph.length) first=index;
      paragraph.push(line);
    }
  }
  scanParagraph();
  return lines;
}
// Only mail treats quoted speech as inert. Keep the report, evidence and
// delivered body untouched, and ignore punctuation inside Markdown code.
function swarmAddressLines(text) {
  const lines = swarmVisibleLines(text,true);
  const source = lines.map(l => l.visible).join('\n');
  const raw = lines.map(l => l.raw.padEnd(l.visible.length)).join('\n');
  const pairs = {'“':'”', '‘':'’', '「':'」', '『':'』', '«':'»', '"':'"', "'":"'"};
  const pending = new Map(), spans = new Map();
  for (const {0:q,index:i} of source.matchAll(/\\[\s\S]|[“”‘’「」『』«»"']/g)) {
    if (q.length > 1) continue; // escaped punctuation
    if ((q === "'" || q === '’') && /[a-z0-9]/i.test(source.charAt(i-1)) &&
        /[a-z0-9]/i.test(source.charAt(i+1))) continue;
    const stack = pending.get(q);
    // Markdown spans have already been masked. Consult the original position
    // for a possessive suffix. A pending quote can still close after a plural.
    if(q==="'"&&!stack?.length&&(
      (/[sS]/.test(source[i-1]||'')&&!/[a-z0-9]/i.test(source[i+1]||''))||
      (raw.charCodeAt(i-1)===96&&/^[sS]\b/.test(source.slice(i+1)))))continue;
    if (stack?.length) spans.set(stack.pop(), i+1);
    else if (pairs[q]) {
      if (!pending.has(pairs[q])) pending.set(pairs[q], []);
      pending.get(pairs[q]).push(i);
    }
  }
  if (!spans.size) return lines;
  // Blank only complete pairs, including nested and multiline quotations.
  const parts = [];
  let start = 0;
  for (let i = 0; i < source.length; i++) {
    const end = spans.get(i);
    if (!end) continue;
    parts.push(source.slice(start,i), source.slice(i,end).replace(/[^\n]/g,' '));
    start = end;
    i = end-1;
  }
  const masked = (parts.join('') + source.slice(start)).split('\n');
  for (const [i,line] of lines.entries()) line.visible = masked[i];
  return lines;
}

// Read only the contiguous address list on the original line. Blanking
// quoted text or code must never promote a later mention to an address.
function swarmMailLines(text, sender) {
  const addressed = [];
  const handle = /@([a-zA-Z0-9_-]+)(?=$|[\s,，、:：。！？!?])/y;
  const separator = /(?:\s*[,，、]\s*|\s+)/y;
  for (const {raw,visible} of swarmAddressLines(text)) {
    const prefix = /^发送\s+(?=@)/.exec(raw)?.[0] || '';
    if (!raw.startsWith('@',prefix.length) || !visible.startsWith(prefix+'@')) continue;
    const targets = new Set();
    let pos = prefix.length;
    while (pos < raw.length) {
      handle.lastIndex = pos;
      const match = handle.exec(raw);
      if (!match) break;
      targets.add(match[1] === 'coordinator' ? '@plan' : match[1]);
      pos = handle.lastIndex;
      separator.lastIndex = pos;
      if (!separator.test(raw)) break;
      pos = separator.lastIndex;
    }
    if (!targets.size || !/[^,\s，、:：。！？!?]/u.test(raw.slice(pos))) continue;
    // A recipient repeating a group address is quoting the request. Only an
    // explicit send can forward it. Keep the original line for the report.
    if (targets.has(sender)) {
      if (!prefix) continue;
      if (targets.size > 1) targets.delete(sender);
    }
    addressed.push({raw:raw.slice(prefix.length),send:!!prefix,targets});
  }
  return addressed;
}

function swarmRecipients(text, members, sender) {
  const ids = new Set(members.map(m => m.id));
  const found = new Map();
  const lines = Array.isArray(text) ? text : swarmMailLines(text,sender);
  for (const {targets,raw} of lines) {
    for (const id of targets) {
      if (!ids.has(id) || id === sender) continue;
      if (!found.has(id)) found.set(id, new Set());
      found.get(id).add(raw);
    }
  }
  return [...found].map(([to,lines]) => ({to,body:[...lines].join('\n')}));
}
swarmRecipients.mailLines=swarmMailLines;
swarmRecipients.addressLines=swarmAddressLines;
swarmRecipients.visibleLines=swarmVisibleLines;
swarmRecipients.isReviewLabel=line=>/^(?:\*\*)?复核(?:总评|结论)?(?:[ \t:：]|$)/u.test(line);
if (typeof module !== 'undefined') module.exports = swarmRecipients;
