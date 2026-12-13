import { describe, expect, test } from 'bun:test';
import { extractDomain } from './engine.js';

describe('extractDomain', () => {
  test('extracts plain host patterns', () => {
    expect(extractDomain('||example.com^')).toBe('example.com');
    expect(extractDomain('||example.com^$third-party')).toBe('example.com');
    expect(extractDomain('|https://example.com/path')).toBe('example.com');
  });

  test('skips $popup rules instead of turning them into global host blocks', () => {
    // Regression: ABPindo ||shopee.co.id^$popup (scoped to specific source
    // domains) must not become a global block of shopee.co.id.
    expect(extractDomain('||shopee.co.id^$popup,domain=berkasdrive.*|nimegami.*')).toBeNull();
    expect(extractDomain('||ads.example.com^$third-party,popup')).toBeNull();
  });

  test('keeps negated ~popup rules as host patterns', () => {
    expect(extractDomain('||example.com^$~popup')).toBe('example.com');
  });
});
