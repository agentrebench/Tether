'use strict';
// A clean app should offer setup without downloading anything or running a shell command.
window.tetherUISmoke = async first => {
  const checks = [];
  const check = (ok, label) => { if (!ok) throw Error(label); checks.push(label); };
  const setup = $('chat-setup'), feedback = $('chat-feedback');
  try {
    for (let i = 0; i < 200 && (setup.hidden || !first.shell?.editing()); ++i)
      await new Promise(resolve => setTimeout(resolve, 50));
    check(!setup.hidden && setup.offsetWidth && feedback.textContent.includes('24.5 GB'),
          'The first launch shows the model size and an optional setup command');
    check($('agent-mode').disabled && !$('chat-retry').hidden && first.shell.editing(),
          'A live shell is available while the model is offline');
    check(inside(feedback) && inside(setup) && inside($('chat-retry')) &&
          feedback.scrollWidth <= feedback.clientWidth, 'Setup controls fit');
    await request('snapshot', {name:'terminal'});
    setup.click();
    check(await request('clipboardText') === '/Applications/Tether.app/Contents/Resources/bin/tether setup --qwen4',
          'The test pasteboard contains only the bundled setup command without a newline');
    check(first.shell.editing() && panes.size === 1, 'Copy keeps the original prompt idle');
    send({type:'smoke',result:{ok:true,checks}});
  } catch (error) {
    send({type:'smoke',result:{ok:false,checks,error:error.message,stack:error.stack}});
  }
  function inside(element) {
    const r = element.getBoundingClientRect();
    return r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
  }
};
