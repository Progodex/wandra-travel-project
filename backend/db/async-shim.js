// Minimal async shim for wrapping modules
function wrapModule(mod) {
  const out = {};
  for (const k in mod) {
    if (typeof mod[k] === 'function') {
      out[k] = async (...args) => Promise.resolve(mod[k](...args));
    } else {
      out[k] = mod[k];
    }
  }
  return out;
}
module.exports = { wrapModule };
