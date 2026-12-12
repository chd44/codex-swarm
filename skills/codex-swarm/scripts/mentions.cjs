// Shared by the mail router and the browser's classic scripts.
function swarmVisibleLines(text) {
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
      lines.push({index:first+i, visible:line.trim(), raw:paragraph[i].trim()});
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
function swarmRecipients(text, members, sender) {
  const handles = new Map(members.map(({id}) => [id === '@plan' ? '@coordinator' : '@' + id, id]));
  const found = new Map();
  for (const {visible,raw} of swarmVisibleLines(text)) {
    for (const match of visible.matchAll(/(?<![\w@\\])(?:\\\\)*(@[a-zA-Z0-9_-]+)/g)) {
      const id = handles.get(match[1]);
      if (!id || id === sender) continue;
      if (!found.has(id)) found.set(id, new Set());
      found.get(id).add(raw);
    }
  }
  return [...found].map(([to,lines]) => ({to,body:[...lines].join('\n')}));
}
swarmRecipients.visibleLines=swarmVisibleLines;
if (typeof module !== 'undefined') module.exports = swarmRecipients;
