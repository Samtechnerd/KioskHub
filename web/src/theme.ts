/** Light / dark / follow-the-system, remembered per browser. index.html applies it before the first paint. */
export type Theme = 'auto' | 'light' | 'dark';
const KEY = 'kh.theme';

export function getTheme(): Theme {
  const t = localStorage.getItem(KEY);
  return t === 'light' || t === 'dark' ? t : 'auto';
}

export function setTheme(t: Theme) {
  if (t === 'auto') {
    localStorage.removeItem(KEY);
    delete document.documentElement.dataset.theme;
  } else {
    localStorage.setItem(KEY, t);
    document.documentElement.dataset.theme = t;
  }
}

export const NEXT_THEME: Record<Theme, Theme> = { auto: 'light', light: 'dark', dark: 'auto' };
export const THEME_LABEL: Record<Theme, string> = {
  auto: 'Theme: follows your system',
  light: 'Theme: light',
  dark: 'Theme: dark',
};
