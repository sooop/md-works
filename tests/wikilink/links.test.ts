import { describe, it, expect, vi } from 'vitest';
import { LinkCache, backlinksFromSources, backlinksFromLines, outgoingLinks, snippetAround } from '../../src/lib/wikilink/links';
import * as parse from '../../src/lib/wikilink/parse';

const docs = [{ path: '회의록' }, { path: 'a/기획' }, { path: 'b/기획' }, { path: '일지' }];

describe('snippetAround', () => {
  it('링크 앞뒤를 잘라 한 줄 문맥으로', () => {
    const line = '가'.repeat(60) + ' [[회의록]] ' + '나'.repeat(60);
    const from = line.indexOf('[[');
    const s = snippetAround(line, from, from + 7);
    expect(s.hit).toBe('[[회의록]]');
    expect(s.before.startsWith('…')).toBe(true);
    expect(s.after.endsWith('…')).toBe(true);
    expect(s.before.length).toBeLessThan(60);
  });
});

describe('backlinksFromSources', () => {
  const sources = [
    { key: '1', path: '일지', content: '첫 줄\n오늘 [[회의록]] 을 썼다\n[[a/기획]]' },
    { key: '2', path: '회의록', content: '자기 [[회의록]]' },
    { key: '3', path: 'a/기획', content: '```\n[[회의록]]\n```\n`[[회의록]]` [[회의록|표시]]' },
  ];

  it('이 글을 가리키는 글과 줄·문맥을 모은다(자기 자신·코드 안 제외)', () => {
    const r = backlinksFromSources('회의록', sources, docs, new LinkCache());
    expect(r.map((g) => g.path).sort()).toEqual(['a/기획', '일지']);
    const log = r.find((g) => g.path === '일지')!, plan = r.find((g) => g.path === 'a/기획')!;
    expect(log.items).toHaveLength(1);
    expect(log.items[0].line).toBe(2);
    expect(log.items[0].snip).toEqual({ before: '오늘 ', hit: '[[회의록]]', after: ' 을 썼다' });
    expect(plan.items[0].line).toBe(4);
  });

  it('이름이 모호한 링크는 어느 쪽의 역링크도 아니다', () => {
    const r = backlinksFromSources('a/기획', [{ key: '1', path: '일지', content: '[[기획]]' }], docs, new LinkCache());
    expect(r).toEqual([]);
  });

  it('내용이 같은 글은 다시 추출하지 않는다(캐시)', () => {
    const spy = vi.spyOn(parse, 'extractWikiLinks');
    const cache = new LinkCache();
    backlinksFromSources('회의록', sources, docs, cache);
    const first = spy.mock.calls.length;
    backlinksFromSources('회의록', sources, docs, cache);
    expect(spy.mock.calls.length).toBe(first);
    const changed = sources.map((s) => (s.key === '1' ? { ...s, content: s.content + ' ' } : s));
    backlinksFromSources('회의록', changed, docs, cache);
    expect(spy.mock.calls.length).toBe(first + 1);
    spy.mockRestore();
  });
});

describe('backlinksFromLines (서버)', () => {
  it('검색으로 얻은 줄에서 이 글을 가리키는 링크만 남긴다', () => {
    const hits = [
      { key: '일지.md', path: '일지', line: 3, text: '앞 [[회의록]] 뒤' },
      { key: '일지.md', path: '일지', line: 9, text: '[[a/기획]]' },
      { key: 'a/기획.md', path: 'a/기획', line: 1, text: '[[회의록|표시]] [[회의록]]' },
      { key: '회의록.md', path: '회의록', line: 1, text: '[[회의록]]' },
    ];
    const r = backlinksFromLines('회의록', docs, hits);
    expect(r.map((g) => [g.path, g.items.map((i) => i.line)]).sort()).toEqual([['a/기획', [1, 1]], ['일지', [3]]].sort());
  });
});

describe('outgoingLinks', () => {
  it('같은 대상은 묶고 있음·없음·모호를 구분한다', () => {
    const r = outgoingLinks('[[회의록]] [[회의록|또]] [[기획]] [[없는 글]]', docs);
    expect(r.map((o) => [o.target, o.res.kind, o.count])).toEqual([
      ['회의록', 'ok', 2], ['기획', 'ambiguous', 1], ['없는 글', 'missing', 1],
    ]);
  });
});
