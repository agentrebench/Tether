'use strict';

// Only supported Markdown nodes create elements. HTML, images and links are
// inert text. Code coloring uses the same span-only filter as the file viewer.
async function renderAnswer(element, text, copy) {
  element.textContent = text;
  if (!text || text.length > 65536) return;
  const tree = await createSourceHighlighter().parseReply(text);
  if (!tree || element.textContent !== text) return;
  const el = chatElement;
  function codeBlock(node) {
    const code = node.value;
    const lang = (node.lang || '').slice(0,32);
    const type = sourceType('sample.' + lang);
    const box = el('div','code-block'), bar = el('div','code-tools');
    const label = el('span','',type[0] ? type[1] : lang || 'Code');
    const button = el('button','','Copy code');
    const pre = el('pre');
    pre.tabIndex = 0;
    pre.setAttribute('aria-label',label.textContent + ' block');
    if (node.highlighted) {
      const lines = sourceLines(code,node.highlighted);
      for (const line of lines.children) {
        if (line !== lines.firstChild) pre.append('\n');
        pre.append(...line.childNodes);
      }
    }
    if (pre.textContent !== code) pre.textContent = code;
    button.onclick = () => {
      copy(code);
      button.textContent = 'Copied';
      setTimeout(() => {button.textContent = 'Copy code';}, 1500);
    };
    bar.append(label,button);
    box.append(bar,pre);
    return box;
  }
  function table(node) {
    const scroller=el('div','table-scroll'), grid=el('table');
    scroller.tabIndex=0;
    scroller.setAttribute('role','region');
    scroller.setAttribute('aria-label','Table');
    const head=grid.createTHead(), body=grid.createTBody();
    for (const [i,row] of node.children.entries()) {
      const tr=(i ? body : head).insertRow();
      for (const [j,cell] of row.children.entries()) {
        const td=el(i ? 'td' : 'th');
        if (!i) td.scope='col';
        const align=node.align?.[j];
        if (['right','center','left'].includes(align)) td.style.textAlign=align;
        fill(td,cell);
        tr.append(td);
      }
    }
    scroller.append(grid);
    return scroller;
  }
  function fill(parent,node) {
    for (const item of node.children || []) {
      let child;
      switch (item.type) {
        case 'text': case 'html': parent.append(item.value); continue;
        case 'inlineCode': parent.append(el('code','',item.value)); continue;
        case 'code': parent.append(codeBlock(item)); continue;
        case 'table': parent.append(table(item)); continue;
        case 'heading': child=el(item.depth===1?'h2':item.depth===2?'h3':'h4'); break;
        case 'paragraph': child=el('p'); break;
        case 'emphasis': child=el('em'); break;
        case 'strong': child=el('strong'); break;
        case 'delete': child=el('del'); break;
        case 'blockquote': child=el('blockquote'); break;
        case 'break': parent.append(el('br')); continue;
        case 'thematicBreak': parent.append(el('hr')); continue;
        case 'list':
          child=el(item.ordered?'ol':'ul');
          if (item.ordered && Number.isSafeInteger(item.start)) child.start=item.start;
          break;
        case 'listItem':
          child=el('li');
          if (typeof item.checked==='boolean') {
            child.className='task-item';
            const status=el('span','',item.checked?'☑':'☐');
            status.setAttribute('aria-label',item.checked?'Done':'Pending');
            child.append(status);
          }
          break;
        case 'link':
          child=el('span','chat-link');
          fill(child,item);
          if (item.url && child.textContent!==item.url) child.append(' (' + item.url + ')');
          parent.append(child);
          continue;
        case 'image': case 'imageReference': parent.append(item.alt || 'Image'); continue;
        case 'footnoteReference': parent.append('[' + item.label + ']'); continue;
        case 'footnoteDefinition': child=el('div','footnote','['+item.label+'] '); break;
        case 'definition': parent.append(el('div','footnote',item.label+' · '+item.url)); continue;
        default:
          if (item.children) fill(parent,item);
          else if (item.value) parent.append(item.value);
          continue;
      }
      fill(child,item);
      parent.append(child);
    }
  }
  const content=document.createDocumentFragment();
  fill(content,tree);
  if (content.childNodes.length) {
    element.classList.add('formatted');
    element.replaceChildren(content);
  }
}
