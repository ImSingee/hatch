import type { AgentThinkingLevel } from '~/db/schema';
import {
  Box,
  Center,
  Loader,
  ScrollArea,
  Stack,
  Text,
  ThemeIcon,
} from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { IconSparkles } from '@tabler/icons-react';
import {
  type ReactElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { toast } from 'sonner';
import { composerDisplayText, hasComposerText } from '~agent/composer-content';
import { nextUserTurn } from '~agent/user-turns';
import { authClient } from '~auth/client';
import { translateError, useI18n, type PlainTranslationKey } from '~i18n';
import type { AgentMessageMode } from '~/db/schema';
import { agentPreferencesQueryOptions } from '~queries/agent-preferences';
import { appsQueryOptions } from '~queries/apps';
import { sessionQueryOptions, sessionsQueryOptions } from '~queries/agent';
import {
  createDraftSendTracker,
  uploadDraftFiles,
  type DraftSend,
} from './draft-send';
import {
  Composer,
  type ComposerFile,
  type ComposerImage,
  type ComposerSubmit,
} from './composer';
import type { AutoRetryStatus } from './agent-error-notice';
import {
  groupTurns,
  isActiveRunStatus,
  persistedWorkPhase,
  replyMessage,
  replySegments,
  segmentTimings,
  userMessageIndexOfTurn,
} from './chat-turns';
import { MessageView } from './message-view';
import {
  enqueuePendingMessage,
  type PendingMessagesResult,
} from './pending-api';
import { PendingTray } from './pending-tray';
import { useLastSelectedModel } from './model-preference';
import { useModelOptions } from './model-options';
import { ModelPicker } from './model-picker';
import { SessionHeader } from './session-header';
import { resolveEffectiveModel, type ModelChoice } from './model-value';
import { StreamingBubble } from './streaming-bubble';
import {
  type ChatMessage,
  expandNativeWebSearches,
  pairToolResults,
} from './types';
import {
  hasVisibleStreamOutput,
  stopAgentAutoRetryRequest,
  type StreamSeed,
  useAgentStream,
} from './use-agent-stream';
import {
  defaultWorkExpanded,
  WorkClockOffset,
  type WorkFrame,
  type WorkPhase,
  type WorkTiming,
} from './work-process';
import classes from './chat.module.css';
import { displaySessionTitle } from './session-title';
import { splitModelValue } from '../../../packages/hatch-platform-ui/app/core/remembered-model';

/**
 * Collapse choices are kept per run and phase: a reply reopened after it
 * finished stays open across refetches, while one that was only toggled while
 * running still folds away once when the run completes.
 */
function workStateKey(runKey: string, phase: WorkPhase): string {
  return `${runKey}:${phase === 'running' ? 'live' : 'ended'}`;
}

/** The work a reply did before its `segment`-th steered message. */
function segmentWorkKey(runKey: string, segment: number): string {
  return `${runKey}:before-steer-${segment}`;
}

/**
 * A Runner may report a stopped or failed run's partial transcript after the
 * terminal event, or never. A settled turn re-reads history on this schedule
 * while it waits, then stays as it is.
 */
const SETTLED_REFRESH_DELAYS_MS = [1000, 2000, 4000, 8000, 15000];

function runTiming(startedAt: string, completedAt: string | null): WorkTiming {
  return {
    startedAt: Date.parse(startedAt),
    ...(completedAt ? { endedAt: Date.parse(completedAt) } : {}),
  };
}

export function Chat({ sessionId }: { sessionId: string }) {
  const { t, locale } = useI18n();
  const errorText = useCallback(
    (error: unknown, fallback: PlainTranslationKey) =>
      translateError(t, locale, error, fallback),
    [locale, t],
  );
  const qc = useQueryClient();
  const sessionQuery = useQuery(sessionQueryOptions(sessionId));
  const appsQuery = useQuery(appsQueryOptions);
  const { groups, options, fallback } = useModelOptions();

  const [model, setModel] = useState<ModelChoice | null>(null);
  const [, rememberModel] = useLastSelectedModel();
  const [reconnectToken, setReconnectToken] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [pendingMessage, setPendingMessage] = useState<{
    userTurn: number;
    message: Extract<ChatMessage, { role: 'user' }>;
  } | null>(null);
  const [consumedRetryIdentity, setConsumedRetryIdentity] = useState<
    string | null
  >(null);
  const [stoppingRunId, setStoppingRunId] = useState<string | null>(null);
  const [workExpanded, setWorkExpanded] = useState<Record<string, boolean>>({});
  const viewportRef = useRef<HTMLDivElement>(null);
  const messagesInnerRef = useRef<HTMLDivElement>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const retryingRef = useRef(false);
  // Whether the viewport is pinned near the bottom. While streaming we only
  // auto-follow when it is, so a user who scrolls up to read earlier output
  // isn't yanked back down on every token.
  const stickToBottomRef = useRef(true);
  // Set when the reader toggles a long prompt. Follow then stays paused,
  // wherever the viewport ends up, until a real new message lands.
  const readPausedRef = useRef(false);
  const RECONNECT_TOAST_ID = 'agent-reconnect';

  const clearReconnectTimer = useCallback(() => {
    if (!reconnectTimerRef.current) return;
    clearTimeout(reconnectTimerRef.current);
    reconnectTimerRef.current = null;
  }, []);

  // Exponential backoff so a server restart / flaky link doesn't hammer the
  // endpoint (and spam toasts) every 750ms. Attempts reset once a connection
  // succeeds (onConnected) or the run ends.
  const scheduleReconnect = useCallback(() => {
    clearReconnectTimer();
    const attempt = reconnectAttemptsRef.current;
    reconnectAttemptsRef.current = attempt + 1;
    const delay = Math.min(15000, 750 * 2 ** attempt);
    // Only surface a toast once the blips look like a real outage, and reuse a
    // stable id so it never stacks.
    if (attempt === 3) {
      toast.error(t('agent.chat.reconnecting'), { id: RECONNECT_TOAST_ID });
    }
    reconnectTimerRef.current = setTimeout(() => {
      reconnectTimerRef.current = null;
      setReconnectToken((value) => value + 1);
    }, delay);
  }, [clearReconnectTimer, t]);

  const onStreamConnected = useCallback(() => {
    clearReconnectTimer();
    if (reconnectAttemptsRef.current > 0) {
      reconnectAttemptsRef.current = 0;
      toast.dismiss(RECONNECT_TOAST_ID);
    }
  }, [clearReconnectTimer]);

  const revalidateSession = useCallback(() => {
    void qc.invalidateQueries({
      queryKey: sessionQueryOptions(sessionId).queryKey,
    });
    void qc.invalidateQueries({ queryKey: sessionsQueryOptions.queryKey });
  }, [qc, sessionId]);

  const revalidateResources = useCallback(() => {
    void qc.invalidateQueries({ queryKey: appsQueryOptions.queryKey });
  }, [qc]);

  const stream = useAgentStream({
    // Terminal events no longer ship the transcript. The live turn stays
    // settled on screen while the session refetch reads what the server just
    // persisted (messages, title, run timing); the release effect below swaps
    // it for history once history holds what it showed.
    onSettled: () => {
      clearReconnectTimer();
      reconnectAttemptsRef.current = 0;
      revalidateResources();
      revalidateSession();
    },
    onDisconnect: scheduleReconnect,
    onSessionChanged: revalidateSession,
    onConnected: onStreamConnected,
  });
  const {
    state: streamState,
    send: sendRun,
    retry: retryRun,
    connect,
    syncSeed,
    reset: resetStream,
    release: releaseStream,
    stop: stopRun,
    answer,
    submitEnv,
    envAnnouncement,
  } = stream;

  const session = sessionQuery.data;
  // Images of messages that were in the tray, for the live bubble that shows
  // them once the run takes them in (its event carries no image data).
  const steerImagesRef = useRef(new Map<string, ComposerImage[]>());
  // Claimed messages leave the tray before their event reaches the live
  // reply; their images stay cached until the reply shows them.
  const steerAwaitingRef = useRef(new Set<string>());
  const pendingMessages = session?.pending?.messages;
  const liveSteerIds = useMemo(
    () =>
      streamState.blocks
        .flatMap((block) => (block.kind === 'steer' ? [block.pendingId] : []))
        .join('\n'),
    [streamState.blocks],
  );
  useEffect(() => {
    const cache = steerImagesRef.current;
    const awaiting = steerAwaitingRef.current;
    const keep = new Set(liveSteerIds ? liveSteerIds.split('\n') : []);
    for (const id of keep) awaiting.delete(id);
    for (const message of pendingMessages ?? []) {
      // Always overwrite: an edit can remove every image.
      cache.set(message.id, message.images);
      keep.add(message.id);
      if (message.status === 'claimed') awaiting.add(message.id);
      else awaiting.delete(message.id);
    }
    // Drop images no tray row, live reply or claimed handover still needs,
    // such as those of cancelled messages.
    for (const id of cache.keys()) {
      if (!keep.has(id) && !awaiting.has(id)) cache.delete(id);
    }
  }, [pendingMessages, liveSteerIds]);
  const steerImages = useCallback(
    (pendingId: string) => steerImagesRef.current.get(pendingId),
    [],
  );
  const activeRun = session?.activeRun;
  const activeRunId = activeRun?.id ?? null;
  const clockOffsetMs = session?.clockOffsetMs ?? 0;
  const sessionRuns = session?.runs;
  const runsByTurn = useMemo(
    () => new Map((sessionRuns ?? []).map((run) => [run.userTurn, run])),
    [sessionRuns],
  );
  // What a snapshot said about its active run, kept after the run leaves
  // `activeRun`. Runs that predate recorded user turns are bound by the server
  // within that same snapshot. A locally started run is bound to the prompt
  // added to that snapshot when the start request succeeds.
  const [observedRun, setObservedRun] = useState<{
    id: string;
    userTurn: number;
    startedAt: string;
  } | null>(null);
  if (
    activeRun?.userTurn != null &&
    (observedRun?.id !== activeRun.id ||
      observedRun.userTurn !== activeRun.userTurn ||
      observedRun.startedAt !== activeRun.startedAt)
  ) {
    setObservedRun({
      id: activeRun.id,
      userTurn: activeRun.userTurn,
      startedAt: activeRun.startedAt,
    });
  }
  // The run behind the live bubble, while it streams or stays settled.
  const liveRunId =
    streamState.active || streamState.outcome ? streamState.runId : undefined;
  const liveRun = useMemo(
    () =>
      liveRunId ? sessionRuns?.find((run) => run.id === liveRunId) : undefined,
    [liveRunId, sessionRuns],
  );
  const liveObserved =
    liveRunId && observedRun?.id === liveRunId ? observedRun : undefined;
  // The snapshot may already hold the live run's reply (persisted just before
  // the run turned terminal); the live bubble renders it until release.
  const liveUserTurn = liveRun?.userTurn ?? liveObserved?.userTurn ?? null;
  const liveStartedAt =
    liveRun?.startedAt ??
    (liveRunId && activeRun?.id === liveRunId
      ? activeRun.startedAt
      : liveObserved?.startedAt);
  // Once history knows the run's end, that canonical time wins over when the
  // terminal event happened to reach this browser.
  const liveCompletedAt = liveRun?.completedAt
    ? Date.parse(liveRun.completedAt)
    : undefined;
  // A settled run has stopped streaming even if the snapshot still lists it.
  const activeRunSettled = Boolean(
    activeRunId && streamState.outcome && streamState.runId === activeRunId,
  );
  const activeRunSeed = useMemo<StreamSeed | undefined>(
    () =>
      activeRun
        ? {
            pendingEnvRequest: activeRun.pendingEnvRequest,
            pendingAsk: activeRun.pendingEnvRequest
              ? null
              : activeRun.pendingAsk,
          }
        : undefined,
    [activeRun],
  );
  const activeRunSeedRevision = sessionQuery.dataUpdatedAt || undefined;
  const sessionModel =
    session?.providerId && session?.modelId
      ? `${session.providerId}:${session.modelId}`
      : null;
  // The model the chat last ran with, by name when the catalog still has it.
  const sessionModelName = session?.modelId
    ? ((sessionModel && options.get(sessionModel)?.label) ?? session.modelId)
    : null;
  const sessionApps = (appsQuery.data ?? [])
    .filter((app) => session?.appIds.includes(app.id))
    .sort((left, right) => left.name.localeCompare(right.name));
  // The composer's pick, else the chat's own model and level, else the
  // user's default model.
  const effectiveModel = resolveEffectiveModel(
    options,
    model,
    { value: sessionModel, thinkingLevel: session?.thinkingLevel },
    fallback,
  );
  const effectiveValue = effectiveModel?.value ?? null;
  const effectiveThinking = effectiveModel?.thinkingLevel ?? null;
  const effectiveModelParts = useMemo(() => {
    const parts = effectiveValue ? splitModelValue(effectiveValue) : null;
    return parts && effectiveThinking
      ? { ...parts, thinkingLevel: effectiveThinking }
      : null;
  }, [effectiveValue, effectiveThinking]);

  const messages = useMemo(() => {
    const history = (session?.messages ?? []) as unknown as ChatMessage[];
    // A background snapshot may already contain the submitted turn. Keep
    // exactly one prompt while the start request and history race.
    return pendingMessage && nextUserTurn(history) === pendingMessage.userTurn
      ? [...history, pendingMessage.message]
      : history;
  }, [pendingMessage, session?.messages]);
  // Memoize the rendered transcript so a streaming token — which only updates
  // local `streamState` — doesn't re-run every past message's markdown/KaTeX
  // parse. While a run streams, `session.messages` is stable, so `turns`,
  // `toolResults`, and these elements stay referentially identical and React
  // skips re-rendering the whole history; only the live `StreamingBubble` below
  // re-renders per delta. (Re-rendering the entire transcript on every token
  // was pegging the browser's main thread and freezing the UI mid-run.)
  const renderMessages = useMemo(
    () => expandNativeWebSearches(messages),
    [messages],
  );
  const toolResults = useMemo(
    () => pairToolResults(renderMessages),
    [renderMessages],
  );
  const turns = useMemo(() => groupTurns(renderMessages), [renderMessages]);
  // User turns whose reply the transcript already holds.
  const answeredTurns = useMemo(
    () =>
      new Set(
        turns.flatMap((turn) =>
          turn.kind === 'assistant' && turn.userTurn !== null
            ? [turn.userTurn]
            : [],
        ),
      ),
    [turns],
  );
  // The server decides which failed turn can be replayed (the latest run
  // failed or was interrupted and nothing newer exists in the transcript).
  const retryState = session?.retry ?? null;
  const retryInput = useMemo(() => {
    if (!retryState) return null;
    const userMessageIndex = userMessageIndexOfTurn(
      messages,
      retryState.userTurn,
    );
    return userMessageIndex === -1
      ? null
      : { userTurn: retryState.userTurn, userMessageIndex };
  }, [messages, retryState]);
  const autoRetry = useMemo<AutoRetryStatus | undefined>(
    () =>
      retryState
        ? {
            attempt: retryState.attempt,
            maxAttempts: retryState.maxAttempts,
            nextRetryAt: retryState.nextRetryAt
              ? Date.parse(retryState.nextRetryAt) - clockOffsetMs
              : null,
            waitingForRunner: retryState.waitingForRunner,
          }
        : undefined,
    [clockOffsetMs, retryState],
  );
  const retryRevision = retryInput ? (session?.updatedAt ?? null) : null;
  const retryIdentity =
    retryState && retryInput && retryRevision
      ? `${sessionId}:${retryState.runId}:${retryRevision}`
      : null;
  const runBusy =
    streamState.active ||
    stoppingRunId !== null ||
    (Boolean(activeRun) && !activeRunSettled);
  const busy = runBusy || retrying;

  const [draftSends] = useState(createDraftSendTracker);

  // The default delivery for messages sent while busy; ⌘/Ctrl+Enter sends
  // one in the other mode.
  const userId = authClient.useSession().data?.user.id;
  const messageMode = useQuery({
    ...agentPreferencesQueryOptions(userId ?? ''),
    enabled: Boolean(userId),
  }).data?.messageMode;
  const switchedMode = useCallback(async (): Promise<AgentMessageMode> => {
    if (!userId) throw new Error(t('agent.chat.signInToSend'));
    // Fetched fresh: the preference may have changed elsewhere.
    const { messageMode: preferred } = await qc.fetchQuery(
      agentPreferencesQueryOptions(userId),
    );
    return preferred === 'steer' ? 'queue' : 'steer';
  }, [qc, t, userId]);

  const sessionKey = sessionQueryOptions(sessionId).queryKey;
  // Show the tray an operation returned at once; the refetch confirms it and
  // picks up a run the operation started.
  const applyPendingResult = useCallback(
    (result: PendingMessagesResult) => {
      qc.setQueryData(sessionKey, (old) =>
        old ? { ...old, pending: result.pending } : old,
      );
      revalidateSession();
    },
    [qc, revalidateSession, sessionKey],
  );

  // While the Agent works, a message waits as a pending message and is
  // delivered in the user's queue/steer mode.
  const sendWhileBusy = useCallback(
    async (
      content: ComposerSubmit['content'],
      images: ComposerImage[],
      files: ComposerFile[],
      model: {
        providerId: string;
        modelId: string;
        thinkingLevel: AgentThinkingLevel;
      },
      draft: DraftSend,
      switchMode: boolean,
    ): Promise<boolean> => {
      let attachments;
      try {
        // Omitted, the server applies the user's preference.
        const mode = switchMode ? await switchedMode() : undefined;
        attachments = await uploadDraftFiles(sessionId, files, draft);
        applyPendingResult(
          await enqueuePendingMessage(sessionId, {
            content,
            images,
            attachmentIds: attachments.map((attachment) => attachment.id),
            ...model,
            mode,
            clientMessageId: draft.clientMessageId,
          }),
        );
        return true;
      } catch (error) {
        toast.error(errorText(error, 'agent.chat.sendFailed'));
        return false;
      }
    },
    [applyPendingResult, errorText, sessionId, switchedMode],
  );

  const send = useCallback(
    async (
      content: ComposerSubmit['content'],
      images: ComposerImage[],
      files: ComposerFile[],
      choice: ModelChoice,
      switchMode: boolean,
    ): Promise<boolean> => {
      if (
        !hasComposerText(content) &&
        images.length === 0 &&
        files.length === 0
      )
        return false;
      const split = splitModelValue(choice.value);
      if (!split) return false;
      const parsed = { ...split, thinkingLevel: choice.thinkingLevel };
      // A resend of a draft whose outcome is unknown (the response was lost)
      // names the same message, whichever path it takes now.
      const draft = draftSends.begin(sessionId, { content, images, files });
      if (busy) {
        const sent = await sendWhileBusy(
          content,
          images,
          files,
          parsed,
          draft,
          switchMode,
        );
        if (sent) draftSends.settle(draft);
        return sent;
      }

      let attachments;
      try {
        attachments = await uploadDraftFiles(sessionId, files, draft);
      } catch (error) {
        toast.error(errorText(error, 'agent.chat.uploadFailed'));
        return false;
      }

      const userTurn = nextUserTurn(messages);
      const message: Extract<ChatMessage, { role: 'user' }> = {
        role: 'user',
        content: [
          { type: 'text', text: composerDisplayText(content) },
          ...images.map((image) => ({ type: 'image', ...image })),
        ],
        composerContent: content,
        attachments,
      };
      // Publish the prompt in the same render that starts the work indicator,
      // without putting an unaccepted message into the session cache.
      setPendingMessage({ userTurn, message });
      const started = await sendRun({
        sessionId,
        content,
        images,
        attachmentIds: attachments.map((attachment) => attachment.id),
        providerId: parsed.providerId,
        modelId: parsed.modelId,
        thinkingLevel: parsed.thinkingLevel,
        clientMessageId: draft.clientMessageId,
      });
      if (!started) {
        setPendingMessage(null);
        return false;
      }
      draftSends.settle(draft);
      if ('queued' in started) {
        // An earlier send of this draft already put it in the tray.
        setPendingMessage(null);
        revalidateSession();
        return true;
      }
      // A replayed resend answers the turn its first send already added.
      const runTurn = started.userTurn ?? userTurn;
      const replayed = runTurn < userTurn;
      // A successful start has consumed this exact failure revision even if the
      // new user message cannot be refetched yet (or the run ends before the
      // active state is observed). Any later failure has a new session revision;
      // atomic Retry uses the separate cache-replacement path below. A replay
      // started nothing new, so a failure it returns stays retryable.
      if (retryIdentity && !replayed) setConsumedRetryIdentity(retryIdentity);
      // Surface the run immediately so the connection effect subscribes without
      // waiting for the session refetch round-trip.
      const sessionOptions = sessionQueryOptions(sessionId);
      await qc.cancelQueries({ queryKey: sessionOptions.queryKey });
      qc.setQueryData(sessionOptions.queryKey, (old) =>
        old
          ? {
              ...old,
              messages:
                nextUserTurn(old.messages) === runTurn
                  ? ([...old.messages, message] as typeof old.messages)
                  : old.messages,
              providerId: parsed.providerId,
              modelId: parsed.modelId,
              thinkingLevel: parsed.thinkingLevel,
              retry: null,
              activeRun: {
                id: started.runId,
                status: 'running' as const,
                startedAt: started.startedAt,
                userTurn: runTurn,
                pendingAsk: null,
                pendingEnvRequest: null,
              },
            }
          : old,
      );
      setPendingMessage(null);
      revalidateSession();
      return true;
    },
    [
      busy,
      draftSends,
      errorText,
      messages,
      qc,
      revalidateSession,
      retryIdentity,
      sendRun,
      sendWhileBusy,
      sessionId,
    ],
  );

  // Keep the retry action mounted while its POST is pending so MessageView can
  // show a disabled loading button. Other active runs hide it entirely.
  const canOfferRetry = Boolean(
    retryInput &&
    retryIdentity &&
    consumedRetryIdentity !== retryIdentity &&
    (!runBusy || retrying),
  );
  const retry = useCallback(async () => {
    // React state does not update synchronously, so the ref closes the window in
    // which a rapid double click could create two active runs for one session.
    if (
      retryingRef.current ||
      runBusy ||
      !retryInput ||
      !retryRevision ||
      !effectiveModelParts
    )
      return;
    retryingRef.current = true;
    setRetrying(true);
    try {
      const started = await retryRun({
        sessionId,
        expectedSessionUpdatedAt: retryRevision,
        providerId: effectiveModelParts.providerId,
        modelId: effectiveModelParts.modelId,
        thinkingLevel: effectiveModelParts.thinkingLevel,
      });
      if (!started) {
        // A concurrent tab/run may already have consumed this failed turn.
        // Refresh immediately so a server-side 409 cannot leave a stale Retry
        // action mounted against transcript state that no longer exists.
        revalidateSession();
        return;
      }
      const sessionOptions = sessionQueryOptions(sessionId);
      // Stop an older background refetch from restoring the failed transcript
      // over the optimistic retry snapshot. A repeated failure may land at the
      // same message index, but it receives a new session revision and must be
      // independently retryable after the canonical transcript is refetched.
      await qc.cancelQueries({ queryKey: sessionOptions.queryKey });
      qc.setQueryData(sessionOptions.queryKey, (old) => {
        if (!old) return old;
        // The replacement run answers the retried prompt's user turn (its
        // position among user messages, not its message index). It supersedes
        // that turn's failed run, so the failure is not rebuilt beside the new
        // run while history is re-read; earlier turns keep their runs.
        const userTurn = nextUserTurn(
          old.messages.slice(0, retryInput.userMessageIndex),
        );
        return {
          ...old,
          // The server atomically removed this user message and everything
          // after it before starting the run. Keep one local copy so the
          // retried prompt remains visible without the failed reply.
          messages: old.messages.slice(0, retryInput.userMessageIndex + 1),
          providerId: effectiveModelParts.providerId,
          modelId: effectiveModelParts.modelId,
          thinkingLevel: effectiveModelParts.thinkingLevel,
          retry: null,
          activeRun: {
            id: started.runId,
            status: 'running' as const,
            startedAt: started.startedAt,
            userTurn,
            pendingAsk: null,
            pendingEnvRequest: null,
          },
          runs: [
            ...old.runs.filter((run) => run.userTurn !== userTurn),
            {
              id: started.runId,
              status: 'running' as const,
              userTurn,
              startedAt: started.startedAt,
              completedAt: null,
              error: null,
            },
          ],
        };
      });
      revalidateSession();
    } finally {
      retryingRef.current = false;
      setRetrying(false);
    }
  }, [
    effectiveModelParts,
    qc,
    retryInput,
    retryRevision,
    retryRun,
    revalidateSession,
    runBusy,
    sessionId,
  ]);

  const stopAutoRetry = useMutation({
    mutationFn: () => stopAgentAutoRetryRequest(sessionId),
    onMutate: async () => {
      // Stop the countdown immediately; the refetch below confirms it.
      await qc.cancelQueries({ queryKey: sessionKey });
      qc.setQueryData(sessionKey, (old) =>
        old?.retry
          ? {
              ...old,
              retry: {
                ...old.retry,
                nextRetryAt: null,
                waitingForRunner: false,
              },
            }
          : old,
      );
    },
    onError: () => {
      toast.error(t('agent.chat.stopRetryFailed'));
    },
    onSettled: revalidateSession,
  });
  const stopAutoRetryMutate = stopAutoRetry.mutate;
  const onStopAutoRetry = useCallback(
    () => stopAutoRetryMutate(),
    [stopAutoRetryMutate],
  );
  const stoppingAutoRetry = stopAutoRetry.isPending;
  const retryControls = useCallback(
    (userTurn: number | null) => {
      const show =
        retryInput !== null &&
        userTurn === retryInput.userTurn &&
        canOfferRetry;
      return show
        ? {
            onRetry: retry,
            retrying,
            retryDisabled: !effectiveModelParts,
            autoRetry,
            onStopAutoRetry,
            stoppingAutoRetry,
          }
        : {};
    },
    [
      autoRetry,
      canOfferRetry,
      effectiveModelParts,
      onStopAutoRetry,
      retry,
      retryInput,
      retrying,
      stoppingAutoRetry,
    ],
  );

  // A reader toggling a long prompt is reading history, so streamed output
  // must not pull them away before the next message. Collapsing can leave the
  // viewport below the shortened bubble; bring its top back into view so the
  // reader keeps their place.
  const onUserMessageToggle = useCallback(
    (bubble: HTMLElement, expanded: boolean) => {
      readPausedRef.current = true;
      stickToBottomRef.current = false;
      const viewport = viewportRef.current;
      if (expanded || !viewport) return;
      const offset =
        bubble.getBoundingClientRect().top -
        viewport.getBoundingClientRect().top;
      if (offset < 0) viewport.scrollTop += offset;
    },
    [],
  );

  // Opening or folding a work process is reading too: its height change must
  // not pull the reader to the bottom before the next message lands. Folding
  // on completion is not a reader toggle and keeps following.
  const toggleWork = useCallback((key: string, expanded: boolean) => {
    readPausedRef.current = true;
    stickToBottomRef.current = false;
    setWorkExpanded((current) => ({ ...current, [key]: !expanded }));
  }, []);
  const workFrame = useCallback(
    (runKey: string, phase: WorkPhase, timing: WorkTiming): WorkFrame => {
      const key = workStateKey(runKey, phase);
      const expanded = workExpanded[key] ?? defaultWorkExpanded(phase);
      return {
        phase,
        timing,
        expanded,
        onToggle: () => toggleWork(key, expanded),
      };
    },
    [toggleWork, workExpanded],
  );

  const renderedTurns = useMemo(
    () =>
      turns.flatMap((turn) => {
        if (turn.kind === 'user') {
          const rows = [
            <MessageView
              key={turn.key}
              message={turn.message}
              toolResults={toolResults}
              onUserMessageToggle={onUserMessageToggle}
            />,
          ];
          // A run that failed or was stopped without persisting any reply
          // still owes its turn a notice; the live bubble shows its own.
          const run = runsByTurn.get(turn.userTurn);
          if (
            run &&
            !answeredTurns.has(turn.userTurn) &&
            turn.userTurn !== liveUserTurn &&
            !isActiveRunStatus(run.status) &&
            run.status !== 'completed'
          ) {
            rows.push(
              <MessageView
                key={`${turn.key}:ended`}
                message={replyMessage([], undefined, undefined, run)}
                {...retryControls(turn.userTurn)}
                work={workFrame(
                  run.id,
                  persistedWorkPhase(run, undefined),
                  runTiming(run.startedAt, run.completedAt),
                )}
              />,
            );
          }
          return rows;
        }
        if (liveUserTurn !== null && turn.userTurn === liveUserTurn) return [];
        const run =
          turn.userTurn === null ? undefined : runsByTurn.get(turn.userTurn);
        const runKey = run?.id ?? turn.key;
        // Each steered message is a message of its own between the work
        // before it and the reply after it (see `replySegments`).
        const segments = replySegments(
          turn.blocks,
          (block) => block.type === 'steer',
        );
        const steers = segments.flatMap((segment) => {
          const block =
            segment.steer === undefined
              ? undefined
              : turn.blocks[segment.steer];
          return block?.type === 'steer' ? [block.message] : [];
        });
        const timings = segmentTimings(
          run ? runTiming(run.startedAt, run.completedAt) : null,
          steers.map((message) => message.injectedAt),
        );
        return segments.flatMap((segment, index) => {
          const rows: ReactElement[] = [];
          const blocks = turn.blocks.slice(segment.start, segment.end);
          const last = index === segments.length - 1;
          if (last) {
            rows.push(
              <MessageView
                key={turn.key}
                message={replyMessage(
                  blocks,
                  turn.stopReason,
                  turn.errorMessage,
                  run,
                )}
                toolResults={toolResults}
                apps={appsQuery.data}
                {...retryControls(turn.userTurn)}
                work={workFrame(
                  runKey,
                  persistedWorkPhase(run, turn.stopReason),
                  timings[index],
                )}
              />,
            );
          } else if (blocks.length > 0) {
            rows.push(
              <MessageView
                key={`${turn.key}:segment-${index}`}
                message={{ role: 'assistant', content: blocks }}
                toolResults={toolResults}
                apps={appsQuery.data}
                work={workFrame(
                  segmentWorkKey(runKey, index),
                  'completed',
                  timings[index],
                )}
              />,
            );
          }
          if (!last) {
            rows.push(
              <MessageView
                key={`${turn.key}:steer-${index}`}
                message={steers[index]}
                toolResults={toolResults}
                onUserMessageToggle={onUserMessageToggle}
              />,
            );
          }
          return rows;
        });
      }),
    [
      answeredTurns,
      appsQuery.data,
      liveUserTurn,
      onUserMessageToggle,
      retryControls,
      runsByTurn,
      toolResults,
      turns,
      workFrame,
    ],
  );

  const liveStarted = liveStartedAt ? Date.parse(liveStartedAt) : null;
  const liveEnded =
    liveCompletedAt ??
    (streamState.endedAt === undefined
      ? undefined
      : streamState.endedAt + clockOffsetMs);
  const liveWork = workFrame(
    streamState.runId ?? 'pending',
    streamState.outcome ?? 'running',
    liveStarted === null
      ? null
      : {
          startedAt: liveStarted,
          ...(liveEnded === undefined ? {} : { endedAt: liveEnded }),
        },
  );

  const liveRunKey = streamState.runId ?? 'pending';
  const liveEarlierWork = useCallback(
    (segment: number, timing: WorkTiming) =>
      workFrame(segmentWorkKey(liveRunKey, segment), 'completed', timing),
    [liveRunKey, workFrame],
  );

  // Return acceptance so the composer keeps the draft if the run fails to start
  // (e.g. an oversized payload the server rejects) instead of losing it.
  const onComposerSubmit = ({
    content,
    images,
    files,
    switchMode,
  }: ComposerSubmit): Promise<boolean> => {
    if (!effectiveModel) return Promise.resolve(false);
    return send(content, images, files, effectiveModel, switchMode);
  };

  const selectModel = useCallback(
    (value: string, thinkingLevel: AgentThinkingLevel) => {
      const choice = { value, thinkingLevel };
      setModel(choice);
      rememberModel(choice);
    },
    [rememberModel],
  );

  const stop = () => {
    clearReconnectTimer();
    const runId = session?.activeRun?.id;
    // Until the cancel response and the snapshot after it land, the stopped
    // turn stays frozen on screen (its partial reply is persisted only once
    // the runner acknowledges) and the composer stays busy.
    if (runId) setStoppingRunId(runId);
    void stopRun(runId).finally(async () => {
      await qc.invalidateQueries({
        queryKey: sessionQueryOptions(sessionId).queryKey,
      });
      void qc.invalidateQueries({ queryKey: sessionsQueryOptions.queryKey });
      setStoppingRunId((current) => (current === runId ? null : current));
    });
  };

  // One effect owns the event-stream subscription for the active run: it opens
  // the stream on setup and aborts it on cleanup. Because connect and abort live
  // in the same effect, React's passive-effect teardown/re-run cycle (Suspense
  // hide/show, remounts) re-establishes the stream instead of leaving it
  // canceled — which previously left the chat stuck on "Thinking…".
  //
  // Persisted prompt metadata is synchronized separately. In particular, a
  // successful session refetch must not tear down this connection and bypass
  // the reconnect timer's exponential backoff.
  useEffect(() => {
    if (!activeRunId) return;
    syncSeed(activeRunId, activeRunSeed, activeRunSeedRevision);
  }, [activeRunId, activeRunSeed, activeRunSeedRevision, syncSeed]);

  const streamSettled = Boolean(streamState.outcome);
  useEffect(() => {
    if (!activeRunId) {
      // Keep a settled turn until its canonical transcript lands, but clear a
      // non-terminal live state when the session says no run owns it.
      if (!streamSettled) resetStream();
      return;
    }
    // The run already ended on its stream; don't replay it while the snapshot
    // that still lists it as active is being refreshed.
    if (activeRunSettled) return;
    return connect(activeRunId);
  }, [
    activeRunId,
    activeRunSettled,
    connect,
    reconnectToken,
    resetStream,
    sessionId,
    streamSettled,
  ]);

  // Swap a settled live turn for history only once history really holds what
  // it showed; until then the live turn stays and any persisted copy of its
  // reply stays hidden, so a failed or late refetch never blanks it.
  const settledRunId = streamState.outcome ? streamState.runId : undefined;
  const settledOutcome = streamState.outcome;
  const settledShowsOutput = Boolean(
    settledOutcome && hasVisibleStreamOutput(streamState.blocks),
  );
  const liveReplyPersisted =
    liveUserTurn !== null && answeredTurns.has(liveUserTurn);
  useEffect(() => {
    if (!settledRunId || !session || stoppingRunId === settledRunId) return;
    if (session.activeRun?.id === settledRunId) return;
    const run = session.runs.find((entry) => entry.id === settledRunId);
    if (run && isActiveRunStatus(run.status)) return;
    // A newer run (an automatic or manual retry) now answers this turn, even
    // if it already ended: history renders that run and its retry controls.
    const turnRun =
      liveUserTurn === null
        ? undefined
        : session.runs.find((entry) => entry.userTurn === liveUserTurn);
    if (turnRun && turnRun.id !== settledRunId) {
      releaseStream(settledRunId);
      return;
    }
    // `done` follows the persisted transcript, so a snapshot that no longer
    // runs a completed run holds its reply. A stop or interruption can end
    // the run before (or without) its partial transcript: keep what was shown
    // until the matching reply arrives. A run that showed nothing can go once
    // history renders its notice from the run itself.
    if (
      settledOutcome !== 'completed' &&
      !liveReplyPersisted &&
      (settledShowsOutput || !run)
    ) {
      return;
    }
    releaseStream(settledRunId);
  }, [
    liveReplyPersisted,
    liveUserTurn,
    releaseStream,
    session,
    settledOutcome,
    settledRunId,
    settledShowsOutput,
    stoppingRunId,
  ]);

  useEffect(() => {
    if (!settledRunId || stoppingRunId === settledRunId) return;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const delay = SETTLED_REFRESH_DELAYS_MS[attempt];
      if (delay === undefined) return;
      timer = setTimeout(() => {
        attempt += 1;
        void qc.invalidateQueries({
          queryKey: sessionQueryOptions(sessionId).queryKey,
        });
        schedule();
      }, delay);
    };
    schedule();
    return () => clearTimeout(timer);
  }, [qc, sessionId, settledRunId, stoppingRunId]);

  useEffect(() => clearReconnectTimer, [clearReconnectTimer]);

  const previousTopRef = useRef(0);
  const scrollToBottom = useCallback((force = false) => {
    const viewport = viewportRef.current;
    if (!viewport || (!force && readPausedRef.current)) return;
    const top = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    // A second follow attempt can run before the user's scroll event, too.
    // Observe that pending upward movement before overwriting its position.
    if (
      !force &&
      viewport.scrollTop < previousTopRef.current &&
      top - viewport.scrollTop >= 80
    ) {
      stickToBottomRef.current = false;
      return;
    }
    // Record the destination synchronously. The resulting scroll event can be
    // coalesced with a user's upward movement before it is delivered.
    previousTopRef.current = top;
    viewport.scrollTo({ top });
  }, []);

  // Re-evaluate the bottom pin whenever the viewport scrolls. During a reading
  // pause, scroll events (collapse alignment, clamping when content shrinks,
  // scroll anchoring) must not re-pin, even at the bottom.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    previousTopRef.current = el.scrollTop;
    const onScroll = () => {
      if (readPausedRef.current) return;
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (distance < 80) {
        stickToBottomRef.current = true;
      } else if (el.scrollTop < previousTopRef.current) {
        // Content/viewport growth can leave a gap without user input. Only
        // upward scrolling should release follow in that case.
        stickToBottomRef.current = false;
      }
      previousTopRef.current = el.scrollTop;
    };
    // Follow depends on transcript movement, not bubbled gestures from nested
    // outputs. scrollToBottom also detects upward movement before this event.
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  // Initial layout, image decoding and composer resizing can change the bottom
  // after the message-count effect has run. Follow those changes while pinned.
  useEffect(() => {
    const viewport = viewportRef.current;
    const content = messagesInnerRef.current;
    if (!viewport || !content) return;
    const observer = new ResizeObserver(() => {
      if (stickToBottomRef.current) {
        scrollToBottom();
      }
    });
    observer.observe(viewport);
    observer.observe(content);
    return () => observer.disconnect();
  }, [scrollToBottom]);

  // A new message (user send / finished turn) always scrolls to the bottom and
  // re-pins follow, ending any reading pause; this also covers the initial
  // load. Stream state changes are not messages and never end the pause.
  useEffect(() => {
    readPausedRef.current = false;
    stickToBottomRef.current = true;
    scrollToBottom(true);
  }, [messages.length, scrollToBottom]);

  // Stream state changes follow only while pinned and never end a reading
  // pause. The observer above also follows late layout changes.
  useEffect(() => {
    if (!stickToBottomRef.current) return;
    scrollToBottom();
  }, [streamState, scrollToBottom]);

  return (
    <WorkClockOffset value={clockOffsetMs}>
      <Box className={classes.chat}>
        <Text
          component="span"
          className={classes.visuallyHidden}
          aria-live="polite"
          aria-atomic="true"
          data-testid="env-announcement"
        >
          {envAnnouncement}
        </Text>
        <SessionHeader
          title={
            session
              ? displaySessionTitle(session.title, t)
              : t('agent.chat.untitled')
          }
          model={sessionModelName}
          runnerId={session?.runnerId ?? null}
          apps={sessionApps}
        />

        <ScrollArea className={classes.messages} viewportRef={viewportRef}>
          <Box className={classes.messagesInner} ref={messagesInnerRef}>
            {sessionQuery.isLoading ? (
              <Center py="xl">
                <Loader />
              </Center>
            ) : messages.length === 0 &&
              !streamState.active &&
              !streamState.outcome ? (
              <Stack align="center" gap={6} py={80}>
                <ThemeIcon
                  size={48}
                  radius="xl"
                  variant="light"
                  color="primary"
                >
                  <IconSparkles size={24} stroke={1.5} />
                </ThemeIcon>
                <Text fw={700}>{t('agent.chat.emptyTitle')}</Text>
                <Text size="sm" c="dimmed" ta="center" maw={360}>
                  {t('agent.chat.emptyBody')}
                </Text>
              </Stack>
            ) : (
              <>
                {renderedTurns}
                {streamState.active || streamState.outcome ? (
                  <StreamingBubble
                    state={streamState}
                    onAnswer={answer}
                    onSubmitEnv={submitEnv}
                    work={liveWork}
                    earlierWork={liveEarlierWork}
                    steerImages={steerImages}
                    retry={
                      liveRunId && retryState?.runId === liveRunId
                        ? retryControls(liveUserTurn)
                        : undefined
                    }
                  />
                ) : null}
              </>
            )}
          </Box>
        </ScrollArea>

        <Box className={classes.composer}>
          <Box className={classes.composerInner}>
            {session?.pending ? (
              <PendingTray
                sessionId={sessionId}
                pending={session.pending}
                apps={appsQuery.data}
                onResult={applyPendingResult}
              />
            ) : null}
            <Composer
              onSubmit={onComposerSubmit}
              queueWhileBusy
              messageMode={messageMode}
              apps={appsQuery.data}
              appsLoading={appsQuery.isLoading}
              appsError={appsQuery.isError}
              busy={busy}
              onStop={stop}
              disabled={!effectiveModel}
              modelControl={
                <ModelPicker
                  groups={groups}
                  value={effectiveValue}
                  thinkingLevel={effectiveThinking}
                  onChange={selectModel}
                  disabled={busy}
                />
              }
            />
          </Box>
        </Box>
      </Box>
    </WorkClockOffset>
  );
}
