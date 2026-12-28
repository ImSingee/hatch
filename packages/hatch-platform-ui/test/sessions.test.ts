/**
 * The chat list across pages and refreshes, and what is unread on this
 * device.
 */
import { describe, expect, it } from 'vitest';
import {
  EMPTY_LIST,
  EMPTY_READ_STATE,
  appendPage,
  goneFrom,
  isUnread,
  MAX_MARKS,
  markSeen,
  readReadState,
  refreshFirstPage,
  removeSession,
  withBaseline,
} from '../app/core/sessions';
import type { SessionList } from '../app/core/sessions';
import type { SessionSummary } from '../app/core/types';

const at = (minute: number) =>
  new Date(Date.UTC(2026, 11, 7, 10, minute)).toISOString();

function chat(id: string, minute: number): SessionSummary {
  return {
    id,
    title: id,
    appIds: [],
    providerId: null,
    modelId: null,
    messageCount: 1,
    updatedAt: at(minute),
    activity: 'idle',
  };
}

const ids = (list: SessionList) => list.sessions.map((row) => row.id);

describe('chat pages', () => {
  it('knows a chat to be gone only where a page would have it', () => {
    const list = {
      sessions: [chat('d', 40), chat('c', 30), chat('b', 20), chat('a', 10)],
      nextCursor: null,
    };
    const page = { sessions: [chat('d', 40), chat('b', 20)], nextCursor: 'p2' };
    expect(goneFrom(list, page)).toEqual(['c']);
    expect(goneFrom(list, { ...page, nextCursor: null })).toEqual(['c', 'a']);
    expect(goneFrom(list, EMPTY_LIST)).toEqual(['d', 'c', 'b', 'a']);
  });

  it('keeps one row per chat, its newest, as a chat moves while paging', () => {
    let list = appendPage(
      EMPTY_LIST,
      { sessions: [chat('e', 50), chat('d', 40)], nextCursor: 'p2' },
      null,
    )!;
    // `b` changed after the first page loaded: a refresh brings it to the
    // top and pushes `d` past the first page, where it stays listed.
    list = refreshFirstPage(list, {
      sessions: [chat('b', 55), chat('e', 50)],
      nextCursor: 'p2b',
    });
    expect(ids(list)).toEqual(['b', 'e', 'd']);
    expect(list.nextCursor).toBe('p2');
    // The next page (keyset after `d`) still carries `b`'s old copy.
    list = appendPage(
      list,
      {
        sessions: [chat('c', 30), chat('b', 20), chat('a', 10)],
        nextCursor: null,
      },
      'p2',
    )!;
    expect(ids(list)).toEqual(['b', 'e', 'd', 'c', 'a']);
    expect(list.sessions[0].updatedAt).toBe(at(55));
    expect(list.nextCursor).toBeNull();
  });

  it('refreshes the first page without losing later pages', () => {
    let list = appendPage(
      EMPTY_LIST,
      { sessions: [chat('d', 40), chat('c', 30)], nextCursor: 'p2' },
      null,
    )!;
    list = appendPage(
      list,
      { sessions: [chat('b', 20), chat('a', 10)], nextCursor: 'p3' },
      'p2',
    )!;
    // `d` was deleted elsewhere; `x` is new.
    list = refreshFirstPage(list, {
      sessions: [chat('x', 45), chat('c', 30)],
      nextCursor: 'p2-new',
    });
    expect(ids(list)).toEqual(['x', 'c', 'b', 'a']);
    // Older pages stay loaded, so paging goes on after them.
    expect(list.nextCursor).toBe('p3');
    // A first page that is the whole list replaces it.
    expect(
      ids(
        refreshFirstPage(list, { sessions: [chat('x', 45)], nextCursor: null }),
      ),
    ).toEqual(['x']);
    expect(ids(removeSession(list, 'c'))).toEqual(['x', 'b', 'a']);
  });

  it('pages on from a fresh first page that does not reach the loaded rows', () => {
    // The whole list is loaded, and `a` is open.
    const list = appendPage(
      EMPTY_LIST,
      {
        sessions: [chat('c', 30), chat('b', 20), chat('a', 10)],
        nextCursor: null,
      },
      null,
    )!;
    // Another device made more chats than a page holds: the fresh page
    // carries none of the loaded chats, and chats lie between them.
    const created = Array.from({ length: 3 }, (_, index) =>
      chat(`n${index}`, 50 - index),
    );
    const fresh = { sessions: created, nextCursor: 'after-n2' };
    expect(ids(refreshFirstPage(list, fresh))).toEqual(['n0', 'n1', 'n2']);
    // The open chat stays listed, so it stays open; paging fills in the
    // chats between.
    const kept = refreshFirstPage(list, fresh, 'a');
    expect(ids(kept)).toEqual(['n0', 'n1', 'n2', 'a']);
    expect(kept.nextCursor).toBe('after-n2');
    // An open chat the page would show, but does not, was deleted.
    expect(
      ids(
        refreshFirstPage(
          list,
          { sessions: [chat('c', 30), chat('a', 10)], nextCursor: 'after-a' },
          'b',
        ),
      ),
    ).toEqual(['c', 'a']);
  });

  it('drops a page asked for before a refresh moved the end of the list', () => {
    let list = appendPage(
      EMPTY_LIST,
      { sessions: [chat('b', 20), chat('a', 10)], nextCursor: 'after-a' },
      null,
    )!;
    // The page after `a` is asked for; meanwhile a refresh brings in more
    // new chats than a page holds, and the list now ends at `n2`.
    list = refreshFirstPage(list, {
      sessions: [chat('n0', 50), chat('n1', 49), chat('n2', 48)],
      nextCursor: 'after-n2',
    });
    const late = { sessions: [chat('z', 5)], nextCursor: null };
    expect(appendPage(list, late, 'after-a')).toBeNull();
    // Read on from where the list ends now, the page joins it.
    expect(
      appendPage(
        list,
        { sessions: [chat('b', 20), chat('a', 10)], nextCursor: 'after-a' },
        'after-n2',
      )?.nextCursor,
    ).toBe('after-a');
  });
});

describe('unread', () => {
  it('starts with nothing unread, then marks what changed after it was seen', () => {
    const rows = [chat('a', 10), chat('b', 20)];
    let state = withBaseline(EMPTY_READ_STATE, rows);
    expect(rows.some((row) => isUnread(state, row))).toBe(false);
    expect(isUnread(state, chat('a', 30))).toBe(true);
    // A chat created after the baseline is unread until opened.
    expect(isUnread(state, chat('n', 25))).toBe(true);
    state = markSeen(state, 'a', at(30));
    expect(isUnread(state, chat('a', 30))).toBe(false);
    // A mark never moves back.
    expect(markSeen(state, 'a', at(15))).toBe(state);
    // The baseline is the instance's newest change, never the device's
    // clock: on an instance with no chats yet, every chat to come is new.
    expect(state.baseline).toBe(at(20));
    expect(isUnread(withBaseline(EMPTY_READ_STATE, []), chat('n', 0))).toBe(
      true,
    );
    // The baseline is set once.
    expect(withBaseline(state, [chat('z', 59)]).baseline).toBe(state.baseline);
  });

  it('keeps chats whose marks it drops read', () => {
    const time = (second: number) =>
      new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
    let state = withBaseline(EMPTY_READ_STATE, []);
    for (let index = 0; index <= MAX_MARKS; index += 1)
      state = markSeen(state, `c${index}`, time(index + 1));
    // The oldest mark went; its chat is no more unread than before.
    expect(Object.keys(state.seen)).toHaveLength(MAX_MARKS);
    expect(state.seen.c0).toBeUndefined();
    expect(isUnread(state, { ...chat('c0', 0), updatedAt: time(1) })).toBe(
      false,
    );
    // A later change to it is unread again.
    expect(isUnread(state, { ...chat('c0', 0), updatedAt: time(900) })).toBe(
      true,
    );
  });

  it('reads back what it stored, and starts over on anything else', () => {
    const state = markSeen(withBaseline(EMPTY_READ_STATE, []), 'a', at(2));
    expect(readReadState(JSON.stringify(state))).toEqual(state);
    for (const text of [null, '', '{', '[]', '{"baseline":5,"seen":{}}'])
      expect(readReadState(text)).toEqual(EMPTY_READ_STATE);
    expect(
      readReadState(
        JSON.stringify({ baseline: at(1), seen: { a: 'soon', b: at(3) } }),
      ),
    ).toEqual({ baseline: at(1), seen: { b: at(3) } });
  });
});
