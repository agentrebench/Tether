'use strict';

// Python owns selection, keyboard navigation, credentials and launch. This view
// only mirrors an opt-in Agent PTY during its initial alternate-screen picker.
function createAgentPicker(pane, container, send, chosen) {
  const keys = [25,26,28,29,31,32,33,34]; // F13–F20, never terminal text or Enter
  const node = (tag, cls, text) => {
    const el = document.createElement(tag);
    el.className = cls;
    if (text) el.textContent = text;
    return el;
  };
  const root = node('section','agent-picker'), panel = node('div','picker-content');
  root.setAttribute('aria-label','Choose an agent');
  const header = node('div','picker-header');
  const squid = node('img','');
  squid.src = 'squid/idle.svg';
  squid.alt = '';
  header.append(squid,node('h1','','Choose an agent'));
  const list = node('div','provider-list');
  const help = node('div','picker-message');
  help.setAttribute('role','status');
  const footer = node('div','picker-actions');
  const prefs = node('button','picker-settings');
  prefs.append(icon('settings'), 'Shell settings');
  footer.append(prefs, node('span','','↑↓ Select    ↵ Start    Esc Close'));
  panel.append(header,list,help,footer);
  root.append(panel);
  let closed = false, previous;
  const revealSelection = () => {
    if (root.isConnected) list.querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
  };
  const observer = new ResizeObserver(revealSelection);

  function key(data) {
    if (closed || pane.closed || !root.isConnected || pane.term.buffer.active.type !== 'alternate') return;
    pane.term.focus();
    send({type:'input',id:pane.id,data});
  }
  prefs.onclick = () => key('\x1bOQ'); // F2
  root.onmousedown = event => {
    if (event.button === 0) { event.preventDefault(); pane.term.focus(); }
  };
  function remove() {
    observer.disconnect();
    root.remove();
    container.classList.remove('picking');
  }
  function close() {
    closed = true;
    remove();
  }
  pane.term.buffer.onBufferChange(buf => { if (buf.type !== 'alternate') remove(); });
  function render(payload) {
    if (closed) return;
    if (payload === 'closed') { close(); return; }
    const result = /^chosen;([0-7])$/.exec(payload);
    if (result) {
      const item = list.children[Number(result[1])];
      if (item) chosen(item.querySelector('.provider-name').textContent);
      close();
      return;
    }
    if (payload === 'settings') { remove(); return; }
    if (pane.term.buffer.active.type !== 'alternate' || payload.length > 16384) return;
    let data;
    try { data = JSON.parse(payload); } catch { return; }
    const {rows,selected,message} = data || {};
    const label = (value, max) => typeof value === 'string' && value.length <= max && !/[\x00-\x1f\x7f-\x9f]/.test(value);
    if (!Array.isArray(rows) || !rows.length || rows.length > keys.length || !Number.isInteger(selected) ||
        selected < 0 || selected > rows.length || !label(message,200) ||
        !rows.every(row => Array.isArray(row) && row.length === 5 && label(row[0],32) &&
          label(row[1],90) && label(row[2],32) && typeof row[3] === 'boolean' && label(row[4],2))) return;
    if (!root.isConnected) {
      container.append(root);
      container.classList.add('picking');
      observer.observe(list);
    }
    const catalog = JSON.stringify(rows);
    if (previous !== catalog) {
      previous = catalog;
      list.replaceChildren(...rows.map(([name,model,status,setup,mark],i) => {
        const row = node('button','provider');
        const marker = node('span','provider-mark', mark);
        marker.setAttribute('aria-hidden','true');
        const description = node('span','provider-model',model);
        description.title = model;
        row.classList.toggle('needs-setup',setup);
        row.append(marker,node('span','provider-name',name),description,
          node('span','provider-status',status),icon('arrow'));
        row.onclick = () => key('\x1b[' + keys[i] + '~');
        return row;
      }));
    }
    const options = [...list.children,prefs];
    options.forEach((el,i) => el.setAttribute('aria-current',String(i === selected)));
    help.textContent = message;
    revealSelection();
  }
  return {render,close};
}
