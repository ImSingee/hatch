import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import {
  Pressable,
  RefreshControl,
  SectionList,
  StyleSheet,
  View,
} from 'react-native';
import { useEffect, useRef } from 'react';
import { useSession } from '../state/session';
import {
  conversationSplit,
  fromConversationList,
  useAgentSelection,
  useConversationScreens,
} from '../state/use-agent-selection';
import { useConversationListRefresh } from '../state/use-conversation-list-refresh';
import { useLifetimeSignal } from '../state/use-lifetime-signal';
import { usePullToRefresh } from '../state/use-pull-to-refresh';
import { FoldContainer, useListDetail } from '../ui/columns';
import { Glyph } from '../ui/glyph';
import { Busy, EmptyState, Notice, errorText } from '../ui/primitives';
import { sectionsOf, stamp } from '../ui/session-dates';
import {
  Masthead,
  PageRoot,
  SectionLabel,
  pageScrollProps,
} from '../ui/screen';
import { Text, useType } from '../ui/text';
import { pill } from '../ui/theme';
import { byLook, controls, look } from '../ui/look';
import { useAccent, usePalette, useTheme } from '../ui/theme-context';
import { Conversation } from './conversation';

export function AgentScreen({ nested = false }: { nested?: boolean }) {
  const { api, origin } = useSession();
  const accent = useAccent();
  const c = usePalette();
  const focused = useIsFocused();
  const queryClient = useQueryClient();
  const signal = useLifetimeSignal();
  // With room for both, the open conversation sits beside the list, its
  // edge on the fold; otherwise it is pushed over the list.
  const { onLayout, onFolds, split } = useListDetail(conversationSplit);
  const [selected, select] = useAgentSelection();
  const onOwnScreen = useConversationScreens();
  const open = (id: string, push = !split) => {
    select(id);
    if (push)
      router.push({
        pathname: '/chat/[id]',
        params: { id, from: fromConversationList },
      });
  };
  // A link names a conversation: open it as a tap on its row would, beside
  // the list or over it. Each delivery carries a new `at`.
  const linked = useLocalSearchParams<{ open?: string; at?: string }>();
  useEffect(() => {
    if (!linked.open || !linked.at) return;
    open(linked.open);
    router.setParams({ open: undefined, at: undefined });
    // Only a new delivery opens it; layout changes are handled below.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [linked.at]);
  // Folding keeps the open conversation open: it moves over the list. The
  // conversation screen returns here when there is room again. A fold while
  // another screen covers this one is kept until the list is shown again,
  // unless there is room for both again first.
  const wide = Boolean(split);
  const wasWide = useRef(wide);
  const folded = useRef(false);
  useEffect(() => {
    if (wasWide.current !== wide) folded.current = !wide;
    wasWide.current = wide;
    if (!folded.current || !focused) return;
    folded.current = false;
    // A conversation that already has its own screen needs no handoff.
    if (selected && !onOwnScreen.includes(selected)) open(selected, true);
    // `open` and `selected` are read when the layout or focus changes.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [wide, focused]);
  const sessions = useQuery({
    queryKey: [origin, 'sessions'],
    queryFn: ({ signal }) => api!.sessions(undefined, signal),
    enabled: Boolean(api),
  });
  const config = useQuery({
    queryKey: [origin, 'config'],
    queryFn: ({ signal }) => api!.config(signal),
    enabled: Boolean(api),
  });
  const create = useMutation({
    mutationFn: () =>
      api!.createSession(config.data?.defaultModel ?? {}, signal()),
    onSuccess: (result) => {
      if (signal().aborted) return;
      void queryClient.invalidateQueries({ queryKey: [origin, 'sessions'] });
      open(result.id);
    },
  });
  // A second tap can land before the pending state renders; one request only.
  const creating = useRef(false);
  const start = () => {
    if (creating.current) return;
    creating.current = true;
    create.mutate(undefined, {
      onSettled: () => {
        creating.current = false;
      },
    });
  };
  const refetchSessions = sessions.refetch;
  useConversationListRefresh(focused, refetchSessions);
  const pull = usePullToRefresh(focused, () => sessions.refetch());
  const list = sessions.data ?? [];
  return (
    <PageRoot nested={nested}>
      <FoldContainer
        onLayout={onLayout}
        onFolds={onFolds}
        style={{ flex: 1, flexDirection: 'row' }}
      >
        <View style={split ? { width: split.leading } : { flex: 1 }}>
          <SectionList
            {...pageScrollProps}
            sections={sectionsOf(list)}
            keyExtractor={(item) => item.id}
            stickySectionHeadersEnabled={false}
            contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 32 }}
            refreshControl={
              <RefreshControl
                refreshing={pull.refreshing}
                onRefresh={pull.onRefresh}
                tintColor={accent.fill}
              />
            }
            ListHeaderComponent={
              <View style={{ gap: 12 }}>
                <View style={{ marginHorizontal: -20 }}>
                  <Masthead
                    eyebrow={
                      sessions.data
                        ? `${list.length} conversation${list.length === 1 ? '' : 's'}`
                        : undefined
                    }
                    title="Agent"
                    nested={nested}
                  />
                </View>
                <StartCard busy={create.isPending} onPress={start} />
                {create.error ? (
                  <Notice
                    tone="danger"
                    title="Couldn’t start a conversation"
                    detail={errorText(create.error)}
                  />
                ) : null}
                {sessions.error && sessions.data ? (
                  <Notice
                    tone="danger"
                    title="Couldn’t refresh"
                    detail={errorText(sessions.error)}
                    action={{
                      label: 'Try again',
                      onPress: () => void sessions.refetch(),
                    }}
                  />
                ) : null}
              </View>
            }
            ListEmptyComponent={
              sessions.isPending ? (
                <Busy label="Finding conversations" />
              ) : sessions.error ? (
                <View style={{ paddingTop: 16 }}>
                  <Notice
                    tone="danger"
                    title="Couldn’t load conversations"
                    detail={errorText(sessions.error)}
                    action={{
                      label: 'Try again',
                      onPress: () => void sessions.refetch(),
                    }}
                  />
                </View>
              ) : (
                <EmptyState
                  glyph="agent"
                  title="A quiet notebook"
                  detail="Your conversations with the Agent are kept on your instance. Start one above."
                />
              )
            }
            renderSectionHeader={({ section }) => (
              <SectionLabel count={section.data.length}>
                {section.title}
              </SectionLabel>
            )}
            renderItem={({ item, index, section }) => (
              <SessionRow
                title={item.title || 'New conversation'}
                stamp={stamp(item.updatedAt)}
                messages={item.messageCount}
                current={Boolean(split) && item.id === selected}
                first={index === 0}
                last={index === section.data.length - 1}
                onPress={() => open(item.id)}
              />
            )}
          />
        </View>
        {split ? (
          <>
            <View style={{ width: split.gutter, alignItems: 'center' }}>
              <View
                style={{
                  flex: 1,
                  width: StyleSheet.hairlineWidth,
                  backgroundColor: c.hairline,
                }}
              />
            </View>
            <View style={{ width: split.trailing }}>
              {selected && onOwnScreen.includes(selected) ? null : selected ? (
                <Conversation key={selected} id={selected} embedded />
              ) : (
                <View
                  style={{ flex: 1, justifyContent: 'center', padding: 20 }}
                >
                  <EmptyState
                    glyph="agent"
                    title="Pick a conversation"
                    detail="Choose one from the list to read it here, or start a new one."
                  />
                </View>
              )}
            </View>
          </>
        ) : null}
      </FoldContainer>
    </PageRoot>
  );
}

function StartCard({ busy, onPress }: { busy: boolean; onPress: () => void }) {
  const accent = useAccent();
  const c = usePalette();
  const { radii, shadows } = useTheme();
  const type = useType();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="New conversation"
      accessibilityHint="Creates a conversation and opens it"
      accessibilityState={{ busy, disabled: busy }}
      disabled={busy}
      onPress={onPress}
      android_ripple={{ color: c.pressed }}
      style={({ pressed }) => ({
        backgroundColor: look === 'ios' && pressed ? c.muted : c.card,
        // iOS: a raised sheet; Material: a filled card, no elevation.
        borderRadius: byLook({ ios: radii.window, android: radii.lg }),
        boxShadow: byLook({ ios: shadows.dock, android: undefined }),
        padding: byLook({ ios: 18, android: 16 }),
        flexDirection: 'row',
        alignItems: 'center',
        gap: 16,
        opacity: busy ? 0.6 : 1,
        overflow: 'hidden',
      })}
    >
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={type.title}>
          {busy ? 'Starting…' : 'What should we make?'}
        </Text>
        <Text style={type.callout}>
          Describe an App, a fix or a half-formed idea.
        </Text>
      </View>
      <View
        style={{
          width: byLook({ ios: 44, android: 56 }),
          height: byLook({ ios: 44, android: 56 }),
          // Material: a floating action button's shape.
          borderRadius: byLook({ ios: pill, android: radii.lg }),
          backgroundColor: accent.fill,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Glyph
          name="plus"
          size={byLook({ ios: 18, android: 24 })}
          color={accent.onFill}
        />
      </View>
    </Pressable>
  );
}

/**
 * A conversation in the list. iOS: a row of an inset grouped list, the
 * date's conversations on one card; Android: a Material list item on the
 * ground. Beside an open conversation, its row is drawn selected.
 */
function SessionRow({
  title,
  stamp: updated,
  messages,
  current,
  first,
  last,
  onPress,
}: {
  title: string;
  stamp: string;
  messages: number;
  current: boolean;
  first: boolean;
  last: boolean;
  onPress: () => void;
}) {
  const accent = useAccent();
  const c = usePalette();
  const { radii } = useTheme();
  const type = useType();
  const ink = current ? accent.onFill : c.ink;
  const soft = current ? accent.onFill : c.inkSoft;
  const text = (
    <>
      <Text
        style={[
          // A list item's headline: iOS's body row, Material's 16/500.
          byLook({ ios: type.body, android: type.heading }),
          { flex: 1, color: ink },
        ]}
        numberOfLines={2}
      >
        {title}
      </Text>
      <Text
        maxFontSizeMultiplier={1.4}
        numberOfLines={1}
        style={[type.small, { color: soft }]}
      >
        {updated}
      </Text>
    </>
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${messages} messages, updated ${updated}`}
      accessibilityState={{ selected: current }}
      onPress={onPress}
      android_ripple={current ? undefined : { color: c.pressed }}
      style={({ pressed }) =>
        look === 'ios'
          ? {
              backgroundColor: current
                ? accent.fill
                : pressed
                  ? c.hover
                  : c.card,
              borderTopLeftRadius: first ? radii.md : 0,
              borderTopRightRadius: first ? radii.md : 0,
              borderBottomLeftRadius: last ? radii.md : 0,
              borderBottomRightRadius: last ? radii.md : 0,
              paddingLeft: controls.inset,
            }
          : {
              minHeight: controls.row,
              paddingHorizontal: 16,
              paddingVertical: 8,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 16,
              borderRadius: radii.md,
              backgroundColor: current ? accent.fill : 'transparent',
              overflow: 'hidden',
            }
      }
    >
      {look === 'ios' ? (
        <View
          style={{
            minHeight: controls.row,
            paddingVertical: 11,
            paddingRight: 14,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            borderBottomWidth: last || current ? 0 : StyleSheet.hairlineWidth,
            borderBottomColor: c.hairline,
          }}
        >
          {text}
          <Glyph
            name="chevron"
            size={13}
            color={current ? accent.onFill : c.outline}
          />
        </View>
      ) : (
        text
      )}
    </Pressable>
  );
}
