/** Keep the browser owned by the daemon, rather than any transient MCP client. */
export function retainBrowserConnection(manager) {
  const close = manager.close.bind(manager);
  const ensure = manager.ensureBrowser.bind(manager);
  const disconnects = new Map();
  manager.close = async () => {};
  manager[Symbol.dispose] = () => {};
  manager[Symbol.asyncDispose] = async () => {};
  manager.abandonPendingAttempt = () => {};
  manager.ensureBrowser = async () => {
    const browser = await ensure();
    if (browser && !disconnects.has(browser)) {
      disconnects.set(browser, browser.disconnect);
      browser.disconnect = async () => {};
      browser.once?.('disconnected', () => disconnects.delete(browser));
    }
    return browser;
  };
  // The daemon is exiting; restore the real operation before upstream close.
  return async () => {
    for (const [browser, disconnect] of disconnects) browser.disconnect = disconnect;
    disconnects.clear();
    await close();
  };
}
