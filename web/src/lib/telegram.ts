/** Telegram Mini App helpers for hosted Gram checkout. */

export interface TelegramThemeParams {
  bg_color?: string;
  text_color?: string;
  hint_color?: string;
  link_color?: string;
  button_color?: string;
  button_text_color?: string;
  secondary_bg_color?: string;
  header_bg_color?: string;
  accent_text_color?: string;
  section_bg_color?: string;
  section_header_text_color?: string;
  subtitle_text_color?: string;
  destructive_text_color?: string;
}

export interface TelegramBackButton {
  show: () => void;
  hide: () => void;
  onClick: (handler: () => void) => void;
  offClick: (handler: () => void) => void;
}

export interface TelegramWebApp {
  ready: () => void;
  expand: () => void;
  close: () => void;
  initData: string;
  initDataUnsafe?: {
    user?: { id: number; first_name?: string };
    start_param?: string;
  };
  themeParams?: TelegramThemeParams;
  BackButton?: TelegramBackButton;
  onEvent?: (event: string, handler: () => void) => void;
  offEvent?: (event: string, handler: () => void) => void;
}

declare global {
  interface Window {
    Telegram?: {
      WebApp?: TelegramWebApp;
    };
  }
}

/** Mini App when Telegram injects initData, or the launch hash carries tgWebAppData. */
export function isTelegramMiniApp(): boolean {
  if (typeof window === "undefined") return false;
  if (window.Telegram?.WebApp?.initData) return true;
  return /tgWebAppData/.test(window.location.hash);
}

const THEME_VAR_MAP: Array<[keyof TelegramThemeParams, string]> = [
  ["bg_color", "--color-background"],
  ["secondary_bg_color", "--color-surface"],
  ["section_bg_color", "--color-surface"],
  ["text_color", "--color-foreground"],
  ["hint_color", "--color-muted"],
  ["subtitle_text_color", "--color-muted"],
  ["button_color", "--color-accent"],
  ["link_color", "--color-accent"],
  ["destructive_text_color", "--color-error"],
];

/** Apply Telegram themeParams onto checkout CSS variables, with the dark fallback outside Telegram. */
export function applyTelegramTheme(theme?: TelegramThemeParams): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (!theme) return;
  for (const [key, cssVar] of THEME_VAR_MAP) {
    const value = theme[key];
    if (value) root.style.setProperty(cssVar, value);
  }
  if (theme.bg_color) {
    document.body.style.background = theme.bg_color;
  }
  if (theme.text_color) {
    document.body.style.color = theme.text_color;
  }
}

export function bootTelegramMiniApp(): TelegramWebApp | null {
  if (typeof window === "undefined") return null;
  const webApp = window.Telegram?.WebApp;
  if (!webApp) return null;
  webApp.ready?.();
  webApp.expand?.();
  applyTelegramTheme(webApp.themeParams);
  return webApp;
}
