// Shared mutable context. app.js fills in the function slots at boot so feature modules
// never import each other (and never import app.js, which would be circular).
export const ctx = {
  state: null,
  send: null,
  pageCommand: null,
  refreshData: null,
  renderView: null,
  renderTools: null,
  renderAll: null,
  setModule: null,
  setFlush: null,
  isStandalone: false
};
