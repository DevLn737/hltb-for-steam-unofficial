import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

interface HeaderRule {
  condition: { requestMethods?: string[]; urlFilter?: string };
  action: { requestHeaders?: Array<{ header: string; operation?: string; value?: string }> };
}

const extensionUserAgent = 'hltb-for-steam-extension (+https://github.com/DevLn737/hltb-for-steam-unofficial)';
const userAgentRule = (rule: HeaderRule | undefined) => rule?.action.requestHeaders
  ?.find((header) => header.header.toLowerCase() === 'user-agent');

describe('HLTB request header rules', () => {
  const rules = JSON.parse(readFileSync('public/rules/hltb-headers.json', 'utf8')) as HeaderRule[];

  it('does not synthesize an Origin header for the initialization GET', () => {
    const init = rules.find((rule) => rule.condition.requestMethods?.includes('get'));
    expect(init?.condition.urlFilter).toBe('|https://howlongtobeat.com/api/search/site/init');
    expect(init?.action.requestHeaders?.map((header) => header.header)).toEqual(['Referer', 'User-Agent']);
  });

  it('uses same-site Origin and Referer only for the search POST', () => {
    const search = rules.find((rule) => rule.condition.requestMethods?.includes('post'));
    expect(search?.condition.urlFilter).toBe('|https://howlongtobeat.com/api/search/site|');
    expect(search?.action.requestHeaders).toEqual(expect.arrayContaining([
      { header: 'Origin', operation: 'set', value: 'https://howlongtobeat.com' },
      { header: 'Referer', operation: 'set', value: 'https://howlongtobeat.com/' },
    ]));
  });

  it('names the extension in the User-Agent instead of sending a browser string', () => {
    // HLTB challenges browser-like User-Agents and binds each token to the User-Agent used at init.
    expect(rules).toHaveLength(2);
    for (const rule of rules) {
      expect(userAgentRule(rule)).toEqual({ header: 'User-Agent', operation: 'set', value: extensionUserAgent });
      expect(extensionUserAgent).not.toMatch(/Mozilla|Chrome|Firefox|Safari|AppleWebKit/);
    }
  });
});
