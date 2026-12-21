'use strict';

// Mark the last *completed* command in xterm's normal scrollback. Do not
// intercept keystrokes, scrape an unfinished line, or read alternate screens.
function createShellLink(pane, {request, notice, refresh, changed}) {
  const term = pane.term;
  let editing = false, pending, recent, start, sequence = 0;
  const lineAt = (buffer, row) => buffer.getLine(row)?.translateToString(true) || '';
  const current = () => !pane.closed && term.buffer.active.type === 'normal';

  function forget() {
    ++sequence;
    start = recent = undefined;
    changed(pane);
  }
  function complete(code) {
    const from = start, revision = ++sequence;
    start = recent = undefined;
    if (!current()) return;
    let text = '';
    if (from && from.cwd === pane.cwd && !from.private) {
      const b = term.buffer.active, end = b.baseY + b.cursorY;
      const lines = [];
      for (let i = Math.max(from.row, end-16); i <= end; ++i) lines.push(lineAt(b, i).slice(0,360));
      text = [from.command, ...lines].join('\n').trim().slice(-2400);
    }
    refresh(pane).then(path => {
      if (pane.closed || revision !== sequence || path !== from?.cwd || !text) return;
      recent = {path, text:'Exit ' + code + '\n' + text};
      changed(pane);
    }).catch(() => {});
    changed(pane);
  }
  function resolve(value) {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.resolve(value);
    pending = null;
  }
  function consume(data) {
    if (!data.startsWith('tether;1;shell;')) return false;
    const message = data.slice('tether;1;shell;'.length);
    if (message === 'editing' || message === 'left') {
      editing = message === 'editing';
      changed(pane);
    } else if (message === 'begin') {
      forget();
      if (current()) {
        const b = term.buffer.active, row = b.baseY + b.cursorY;
        const command = lineAt(b, row - 1).trim().slice(-320);
        // Avoid private prompts, credentials and environment dumps. The
        // worker independently filters any output before model inference.
        const hide = /(?:\b(?:env|printenv|export|set|security|ssh|op|pass|sudo|login|password|secret|token|credentials?)\b|\.env|\.ssh|_KEY=|_TOKEN=)/i.test(command);
        start = {row, command, cwd:pane.cwd, private:hide};
      }
    } else if (/^end;\d{1,3}$/.test(message)) {
      complete(message.slice(4));
    } else if (message === 'moved') {
      forget();
      void refresh(pane).catch(() => {});
    } else if (message === 'failed') {
      notice('Couldn’t change the terminal folder.');
    } else if (message === 'long' && pending) {
      notice('Shorten the command line to send it to Tether.');
      resolve(null);
    } else if (pending && message.startsWith('line;' + pending.token + ';')) {
      const raw = message.slice(38);
      try {
        if (raw.length > 44000) throw Error();
        resolve(new TextDecoder('utf-8', {fatal:true}).decode(Uint8Array.from(atob(raw), c => c.charCodeAt(0))));
      } catch (_) { resolve(null); notice('Couldn’t read the zsh line.'); }
    }
    return true;
  }
  // The gesture arms a single response for this pane. No terminal output on
  // its own can submit a request, approve a tool, or select a working path.
  async function takeLine() {
    if (pending) return null;
    if (!editing || !current()) return '';
    const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), v=>v.toString(16).padStart(2,'0')).join('');
    const line = new Promise(done => {
      pending = {token, resolve:done, timer:setTimeout(() => {
        resolve(null);
        notice('The shell didn’t return a line. Use ⌘1 to type directly to Tether.');
      }, 2500)};
    });
    try { if (!await request('takeLine', {id:pane.id, token})) resolve(''); }
    catch (error) { resolve(null); notice(error.message); }
    return line;
  }
  const subscription = term.buffer.onBufferChange(() => { if (!current()) forget(); });
  return {consume, takeLine, editing:()=>editing && current(), forget,
    recent:()=>recent?.path === pane.cwd && current() ? recent.text : '',
    close() { subscription.dispose(); resolve(null); forget(); }};
}
