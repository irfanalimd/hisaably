export interface ParsedDevice {
  label: string;
  kind: 'mobile' | 'desktop';
}

/**
 * Parses a raw HTTP User-Agent string into a clean, human-readable device + browser label
 * (e.g., "iPhone · Safari", "macOS · Chrome", "Linux · Chrome").
 */
export function parseDeviceLabel(userAgent: string): ParsedDevice {
  const ua = (userAgent || '').trim();
  if (!ua) {
    return { label: 'Unknown device', kind: 'desktop' };
  }

  let os = '';
  let kind: 'mobile' | 'desktop' = 'desktop';

  if (/iPhone/i.test(ua)) {
    os = 'iPhone';
    kind = 'mobile';
  } else if (/iPad/i.test(ua)) {
    os = 'iPad';
    kind = 'mobile';
  } else if (/Android/i.test(ua)) {
    os = 'Android';
    kind = 'mobile';
  } else if (/Macintosh|Mac OS X/i.test(ua)) {
    os = 'macOS';
  } else if (/Windows/i.test(ua)) {
    os = 'Windows';
  } else if (/CrOS/i.test(ua)) {
    os = 'ChromeOS';
  } else if (/Linux/i.test(ua)) {
    os = 'Linux';
  }

  let browser = '';
  if (/EdgA?\/|EdgiOS\//i.test(ua)) {
    browser = 'Edge';
  } else if (/OPR\/|Opera/i.test(ua)) {
    browser = 'Opera';
  } else if (/FxiOS\/|Firefox\//i.test(ua)) {
    browser = 'Firefox';
  } else if (/CriOS\//i.test(ua)) {
    browser = 'Chrome';
  } else if (/Brave/i.test(ua)) {
    browser = 'Brave';
  } else if (/Chrome\/|Chromium\//i.test(ua)) {
    browser = 'Chrome';
  } else if (/Safari\//i.test(ua)) {
    browser = 'Safari';
  } else if (/curl\//i.test(ua)) {
    browser = 'curl';
  }

  if (os && browser) {
    return { label: `${os} · ${browser}`, kind };
  }
  if (os) {
    return { label: os, kind };
  }
  if (browser) {
    return { label: browser, kind };
  }
  return { label: ua.length > 40 ? `${ua.slice(0, 40)}…` : ua, kind };
}
