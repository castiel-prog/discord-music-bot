const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

export const log = {
  info: (...args) => console.log(`[${stamp()}] INFO `, ...args),
  warn: (...args) => console.warn(`[${stamp()}] WARN `, ...args),
  error: (...args) => console.error(`[${stamp()}] ERROR`, ...args),
  debug: (...args) => {
    if (process.env.DEBUG) console.log(`[${stamp()}] DEBUG`, ...args);
  },
};
