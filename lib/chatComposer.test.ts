import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  appendPendingImages,
  chatDraftKey,
  deliveryBadge,
  formatQueuedRemoveLabel,
  getSendButtonLabel,
  homePendingImageKey,
  orderQueuedMessages,
  pendingImageKey,
  pruneStalePendingImages,
  reconcileDraftAfterSend,
  reconcilePendingImagesAfterSend,
  reconcilePerChatErrors,
  reconcileSessionDraftsAfterSend,
  removePendingImageByKey,
  resolveSessionSendModel,
  setSessionDraftValue,
  supportsLiveInput,
  type PendingImageLike,
} from './Chat';
import { DELIVERED_BADGE, QUEUED_BADGE, QUEUED_PAUSED_BADGE } from './messageQueue';
import type { QueuedMessage } from './types';

function makeImg(key: string): PendingImageLike {
  return { key, previewUrl: `blob:test/${key}` };
}

function makeQueued(id: string, text: string, at: number): QueuedMessage {
  return { id, text, at };
}

describe('chat composer pure helpers', () => {
  it('keys home and existing sessions distinctly and isolates drafts on switch', () => {
    assert.equal(chatDraftKey(''), 'home');
    assert.equal(chatDraftKey('sess-a'), 'sess-a');

    const initial: Record<string, string> = {};
    const withA = setSessionDraftValue(initial, 'sess-a', 'draft A');
    assert.deepEqual(initial, {});
    assert.deepEqual(withA, { 'sess-a': 'draft A' });

    const withB = setSessionDraftValue(withA, 'sess-b', 'draft B');
    assert.deepEqual(withB, { 'sess-a': 'draft A', 'sess-b': 'draft B' });
    assert.equal(setSessionDraftValue(withB, 'sess-a', 'draft A'), withB);
    assert.equal(setSessionDraftValue(withB, '', 'ignored'), withB);

    const clearedA = setSessionDraftValue(withB, 'sess-a', '');
    assert.deepEqual(clearedA, { 'sess-b': 'draft B' });
    assert.equal(setSessionDraftValue(clearedA, 'sess-a', ''), clearedA);
  });

  it('reconciles late send results only for the sending chat when unchanged', () => {
    assert.equal(reconcileDraftAfterSend('hello', 'hello'), '');
    assert.equal(reconcileDraftAfterSend('hello edited', 'hello'), 'hello edited');

    const drafts = { 'sess-a': 'sent text', 'sess-b': 'other draft' };
    assert.deepEqual(
      reconcileSessionDraftsAfterSend(drafts, 'sess-a', 'sent text'),
      { 'sess-b': 'other draft' },
    );
    assert.deepEqual(drafts, { 'sess-a': 'sent text', 'sess-b': 'other draft' });

    const edited = { 'sess-a': 'sent text + edit', 'sess-b': 'other draft' };
    assert.equal(reconcileSessionDraftsAfterSend(edited, 'sess-a', 'sent text'), edited);
    assert.equal(reconcileSessionDraftsAfterSend(drafts, 'missing', 'x'), drafts);
  });

  it('tracks pending images per chat and revokes only discarded or sent URLs', () => {
    const imgH = makeImg('h1');
    const imgA1 = makeImg('a1');
    const imgA2 = makeImg('a2');
    const imgB1 = makeImg('b1');

    let store: Record<string, PendingImageLike[]> = {};
    assert.equal(appendPendingImages(store, 'home', []), store);

    store = appendPendingImages(store, 'home', [imgH]);
    store = appendPendingImages(store, 'sess-a', [imgA1, imgA2]);
    store = appendPendingImages(store, 'sess-b', [imgB1]);

    // Late send for sess-a clears only a1, preserving a2, home, and sess-b.
    const afterSend = reconcilePendingImagesAfterSend(store, 'sess-a', new Set(['a1']));
    assert.deepEqual(afterSend.revoked, ['blob:test/a1']);
    assert.deepEqual(afterSend.next['sess-a'], [imgA2]);
    assert.deepEqual(afterSend.next['sess-b'], [imgB1]);
    assert.deepEqual(afterSend.next['home'], [imgH]);

    // Removing the last image deletes the chat bucket and returns its URL for revocation.
    const afterRemove = removePendingImageByKey(afterSend.next, 'sess-a', 'a2');
    assert.deepEqual(afterRemove.revoked, ['blob:test/a2']);
    assert.equal('sess-a' in afterRemove.next, false);
    assert.deepEqual(afterRemove.next['sess-b'], [imgB1]);

    // Removing a non-existent key is a no-op.
    const noopRemove = removePendingImageByKey(afterRemove.next, 'sess-b', 'missing');
    assert.deepEqual(noopRemove.revoked, []);
    assert.equal(noopRemove.next, afterRemove.next);

    // Pruning stale sessions preserves home, active key, and alive sessions.
    const withDead = appendPendingImages(afterRemove.next, 'sess-dead', [makeImg('d1')]);
    const pruned = pruneStalePendingImages(withDead, new Set(['sess-b']), 'home');
    assert.deepEqual(pruned.revoked, ['blob:test/d1']);
    assert.equal('sess-dead' in pruned.next, false);
    assert.deepEqual(pruned.next['home'], [imgH]);
    assert.deepEqual(pruned.next['sess-b'], [imgB1]);
  });

  it('isolates per-chat errors when setting and clearing messages', () => {
    const empty: Record<string, string> = {};
    assert.equal(reconcilePerChatErrors(empty, 'sess-a', ''), empty);

    const withA = reconcilePerChatErrors(empty, 'sess-a', 'Upload failed');
    const withAB = reconcilePerChatErrors(withA, 'sess-b', 'Network error');
    assert.equal(reconcilePerChatErrors(withAB, 'sess-a', 'Upload failed'), withAB);

    const clearedA = reconcilePerChatErrors(withAB, 'sess-a', '');
    assert.deepEqual(clearedA, { 'sess-b': 'Network error' });
    assert.deepEqual(withAB, { 'sess-a': 'Upload failed', 'sess-b': 'Network error' });
  });

  it('selects the right delivery badge for started, delivered, queued, and paused states', () => {
    assert.equal(deliveryBadge(undefined, true), null);
    assert.equal(deliveryBadge('started', false), null);
    assert.equal(deliveryBadge('started', true), null);

    assert.deepEqual(deliveryBadge('delivered', true), {
      kind: 'delivered',
      label: DELIVERED_BADGE,
    });
    assert.deepEqual(deliveryBadge('delivered', false), {
      kind: 'delivered',
      label: DELIVERED_BADGE,
    });

    assert.equal(DELIVERED_BADGE, 'Delivered to running agent');
    assert.equal(QUEUED_BADGE, 'Queued');
    assert.equal(QUEUED_PAUSED_BADGE, 'Queued (paused)');

    assert.deepEqual(deliveryBadge('queued', true), {
      kind: 'queued',
      label: QUEUED_BADGE,
    });
    assert.deepEqual(deliveryBadge('queued', false), {
      kind: 'queued-paused',
      label: QUEUED_PAUSED_BADGE,
    });
  });

  it('preserves FIFO server queue order without mutating input', () => {
    assert.deepEqual(orderQueuedMessages(undefined), []);
    assert.deepEqual(orderQueuedMessages([]), []);

    const q1 = makeQueued('q1', 'first', 100);
    const q2 = makeQueued('q2', 'second', 200);
    const q3 = makeQueued('q3', 'third', 300);
    const input = [q1, q2, q3];

    const ordered = orderQueuedMessages(input);
    assert.deepEqual(ordered.map((x) => x.id), ['q1', 'q2', 'q3']);
    assert.notEqual(ordered, input);
    ordered.reverse();
    assert.deepEqual(input.map((x) => x.id), ['q1', 'q2', 'q3']);
  });

  it('keys home pending images per project and isolates them across switches', () => {
    assert.equal(homePendingImageKey(''), 'home');
    assert.equal(homePendingImageKey('proj-a'), 'home:proj-a');
    assert.equal(homePendingImageKey('proj-b'), 'home:proj-b');

    assert.equal(pendingImageKey('', ''), 'home');
    assert.equal(pendingImageKey('', 'proj-a'), 'home:proj-a');
    assert.equal(pendingImageKey('sess-1', 'proj-a'), 'sess-1');

    const imgA = makeImg('img-a');
    const imgB = makeImg('img-b');
    const imgDead = makeImg('img-dead');
    let store: Record<string, PendingImageLike[]> = {};
    store = appendPendingImages(store, homePendingImageKey('proj-a'), [imgA]);
    store = appendPendingImages(store, homePendingImageKey('proj-b'), [imgB]);
    store = appendPendingImages(store, homePendingImageKey('proj-deleted'), [imgDead]);

    // Switching Home projects does not carry or drop the other project's images.
    const keptWithoutProjects = pruneStalePendingImages(
      store,
      new Set(['sess-1']),
      pendingImageKey('', 'proj-b'),
    );
    assert.deepEqual(keptWithoutProjects.revoked, []);
    assert.deepEqual(keptWithoutProjects.next['home:proj-a'], [imgA]);
    assert.deepEqual(keptWithoutProjects.next['home:proj-b'], [imgB]);

    // When alive project IDs are supplied, only deleted project buckets are revoked.
    const prunedProjects = pruneStalePendingImages(
      store,
      new Set(),
      pendingImageKey('', 'proj-b'),
      new Set(['proj-a', 'proj-b']),
    );
    assert.deepEqual(prunedProjects.revoked, ['blob:test/img-dead']);
    assert.equal('home:proj-deleted' in prunedProjects.next, false);
    assert.deepEqual(prunedProjects.next['home:proj-a'], [imgA]);
    assert.deepEqual(prunedProjects.next['home:proj-b'], [imgB]);
  });

  it('selects send-button labels matching live-input eligibility and queue state', () => {
    assert.equal(supportsLiveInput('claude', false), true);
    assert.equal(supportsLiveInput('claude', true), false);
    assert.equal(supportsLiveInput('codex', false), false);
    assert.equal(supportsLiveInput('agy', false), false);
    assert.equal(supportsLiveInput(undefined, false), false);

    assert.equal(
      getSendButtonLabel({ isHome: true, status: 'running', provider: 'claude', isTeam: false, queueLength: 0 }),
      'Send message',
    );
    assert.equal(
      getSendButtonLabel({ isHome: false, status: 'idle', provider: 'claude', isTeam: false, queueLength: 0 }),
      'Send message',
    );
    assert.equal(
      getSendButtonLabel({ isHome: false, status: 'failed', provider: 'claude', isTeam: false, queueLength: 1 }),
      'Send message',
    );
    assert.equal(
      getSendButtonLabel({ isHome: false, status: 'running', provider: 'claude', isTeam: false, queueLength: 0 }),
      'Send to running agent',
    );
    assert.equal(
      getSendButtonLabel({ isHome: false, status: 'running', provider: 'claude', isTeam: false, queueLength: 2 }),
      'Queue message',
    );
    assert.equal(
      getSendButtonLabel({ isHome: false, status: 'running', provider: 'claude', isTeam: true, queueLength: 0 }),
      'Queue message',
    );
    assert.equal(
      getSendButtonLabel({ isHome: false, status: 'running', provider: 'codex', isTeam: false, queueLength: 0 }),
      'Queue message',
    );
  });

  it('formats accessible queued remove labels with position and snippet', () => {
    assert.equal(
      formatQueuedRemoveLabel(0, 'fix the failing test'),
      'Remove queued message 1: fix the failing test',
    );
    assert.equal(
      formatQueuedRemoveLabel(1, '  multi\n  line\tprompt  '),
      'Remove queued message 2: multi line prompt',
    );
    const longLabel = formatQueuedRemoveLabel(
      2,
      'please refactor the authentication middleware carefully before shipping',
    );
    assert.equal(longLabel.startsWith('Remove queued message 3: '), true);
    assert.equal(longLabel.endsWith('...'), true);
    assert.equal(longLabel.length <= 'Remove queued message 3: '.length + 36, true);

    assert.equal(formatQueuedRemoveLabel(0, '', 1), 'Remove queued message 1: 1 image');
    assert.equal(formatQueuedRemoveLabel(3, '   ', 2), 'Remove queued message 4: 2 images');
    assert.equal(formatQueuedRemoveLabel(0, ''), 'Remove queued message 1');
  });

  it('falls back to the current session model and effort on switch when candidate is invalid', () => {
    const claudeModels = [
      { id: 'claude-opus-5-5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { id: 'claude-sonnet-5-5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    ];
    const codexModels = [
      { id: 'gpt-6.3-astra', efforts: ['low', 'medium', 'high', 'xhigh'] },
    ];

    // Stale Codex model/effort sent right after switching to Claude falls back to Claude's own.
    assert.deepEqual(
      resolveSessionSendModel(claudeModels, 'gpt-6.3-astra', 'xhigh', 'claude-opus-5-5', 'medium'),
      { model: 'claude-opus-5-5', effort: 'medium' },
    );

    // Valid Claude override is preserved.
    assert.deepEqual(
      resolveSessionSendModel(claudeModels, 'claude-sonnet-5-5', 'max', 'claude-opus-5-5', 'medium'),
      { model: 'claude-sonnet-5-5', effort: 'max' },
    );

    // Effort-only override without model change is preserved when valid for the session model.
    assert.deepEqual(
      resolveSessionSendModel(codexModels, '', 'high', 'gpt-6.3-astra', 'medium'),
      { model: 'gpt-6.3-astra', effort: 'high' },
    );

    // Invalid effort for the chosen model falls back to the session's effort or pickEffort default.
    assert.deepEqual(
      resolveSessionSendModel(codexModels, 'gpt-6.3-astra', 'max', 'gpt-6.3-astra', 'medium'),
      { model: 'gpt-6.3-astra', effort: 'medium' },
    );
    assert.deepEqual(
      resolveSessionSendModel(codexModels, 'gpt-6.3-astra', 'max', 'gpt-6.3-astra', 'max'),
      { model: 'gpt-6.3-astra', effort: 'medium' },
    );

    // Empty model catalog keeps the session's own fallback model and effort.
    assert.deepEqual(
      resolveSessionSendModel([], 'gpt-6.3-astra', 'xhigh', 'claude-opus-5-5', 'high'),
      { model: 'claude-opus-5-5', effort: 'high' },
    );
  });
});
