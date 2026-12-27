import { describe, expect, it } from 'vitest';
import { parseDeviceLabel } from './device';

describe('parseDeviceLabel', () => {
  it('parses iPhone Safari', () => {
    const res = parseDeviceLabel(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    );
    expect(res).toEqual({ label: 'iPhone · Safari', kind: 'mobile' });
  });

  it('parses macOS Chrome', () => {
    const res = parseDeviceLabel(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    );
    expect(res).toEqual({ label: 'macOS · Chrome', kind: 'desktop' });
  });

  it('parses Linux Chrome', () => {
    const res = parseDeviceLabel(
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    );
    expect(res).toEqual({ label: 'Linux · Chrome', kind: 'desktop' });
  });

  it('parses Windows Edge and Android Firefox', () => {
    expect(
      parseDeviceLabel(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      ),
    ).toEqual({ label: 'Windows · Edge', kind: 'desktop' });

    expect(
      parseDeviceLabel('Mozilla/5.0 (Android 14; Mobile; rv:131.0) Gecko/131.0 Firefox/131.0'),
    ).toEqual({ label: 'Android · Firefox', kind: 'mobile' });
  });

  it('handles empty user agent gracefully', () => {
    expect(parseDeviceLabel('')).toEqual({ label: 'Unknown device', kind: 'desktop' });
  });
});
