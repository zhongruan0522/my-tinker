export function automationBootstrap(): string {
  return `(() => {
    const call = globalThis.__hostCall, print = globalThis.__print;
    delete globalThis.__hostCall; delete globalThis.__print;
    const invoke = async (domain, name, args = {}, target) => {
      const response = JSON.parse(await call(domain, JSON.stringify({name, args, target})));
      if (!response.ok) throw Object.assign(new Error(response.error.message), response.error);
      return response.value;
    };
    const tab = target => Object.freeze({
      getAXState: (options = {}) => invoke('browser', 'getAXState', options, target),
      getScreenshot: (options = {}) => invoke('browser', 'getScreenshot', options, target),
      goto: url => invoke('browser', 'goto', {url}, target),
      evaluate: code => invoke('browser', 'evaluate', {code}, target),
      goBack: () => invoke('browser', 'goBack', {}, target),
      goForward: () => invoke('browser', 'goForward', {}, target),
      waitFor: options => invoke('browser', 'waitFor', options, target),
      listWebTools: () => invoke('browser', 'listWebTools', {}, target),
      callWebTool: (toolId, args = {}) => invoke('browser', 'callWebTool', {toolId, args}, target),
      getConsoleMessages: (options = {}) => invoke('browser', 'getConsoleMessages', options, target),
      getNetworkRequests: (options = {}) => invoke('browser', 'getNetworkRequests', options, target),
      click: (ref, options = {}) => invoke('browser', 'click', {...options, ref}, target),
      hover: ref => invoke('browser', 'hover', {ref}, target),
      type: (ref, text, options = {}) => invoke('browser', 'type', {...options, ref, text}, target),
      pressKey: key => invoke('browser', 'pressKey', {key}, target),
      scroll: (pages, ref) => invoke('browser', 'scroll', {pages, ref}, target),
      selectOption: (ref, values) => invoke('browser', 'selectOption', {ref, values}, target),
      find: query => invoke('browser', 'find', query, target),
      handleDialog: options => invoke('browser', 'handleDialog', options, target)
    });
    globalThis.browser = Object.freeze({
      getTab: async (options = {}) => tab((await invoke('browser', 'getTab', {}, options.tabId)).tabId),
      listTabs: async () => (await invoke('browser', 'listTabs')).tabs,
      newTab: async url => tab((await invoke('browser', 'newTab', {url})).tabId),
      documentation: () => invoke('browser', 'documentation')
    });
    globalThis.console = Object.freeze({log: (...values) => print(values.map(v => typeof v === 'string' ? v : JSON.stringify(v)).join(' '))});
  })()`
}
