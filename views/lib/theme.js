// Theme sync helper for views outside Agent's .shell (same situation as
// packages/terminal/views/Index.svelte — see apps/thinkiac/AGENTS.md).
// The Shell writes localStorage['think:theme']; this module reads it and
// notifies listeners, since this view opens in its own iframe (its own
// window/document) and needs its own live-sync subscription.

const KEY = 'think:theme';
const LEGACY_KEY = 'agent:theme';

export function getTheme() {
  if (typeof window === 'undefined') return 'dark';
  try {
    const saved = window.localStorage.getItem(KEY);
    if (saved === 'light' || saved === 'dark') return saved;
    return window.localStorage.getItem(LEGACY_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function onThemeChange(callback) {
  if (typeof window === 'undefined') return () => {};
  function handler(event) {
    if (event.key === KEY || event.key === LEGACY_KEY || event.key === null) callback(getTheme());
  }
  window.addEventListener('storage', handler);
  return () => window.removeEventListener('storage', handler);
}
