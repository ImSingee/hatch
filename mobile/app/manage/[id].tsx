import { useQuery } from '@tanstack/react-query';
import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { AppSummary } from '../../src/core';
import { useSession } from '../../src/state/session';
import { useLinkedId } from '../../src/state/use-linked-id';
import { usePullToRefresh } from '../../src/state/use-pull-to-refresh';
import { AppSwitcher } from '../../src/ui/app-switcher';
import { Button } from '../../src/ui/button';
import { ListDetail } from '../../src/ui/columns';
import { Busy, Notice, errorText } from '../../src/ui/primitives';
import { Facts, ResourceHeader, when } from '../../src/ui/resource';
import { GlyphTile, Group, ListRow } from '../../src/ui/rows';
import {
  SectionLabel,
  pageScrollProps,
  readable,
  PageRoot,
} from '../../src/ui/screen';
import { statusText } from '../../src/ui/status';
import { byLook } from '../../src/ui/look';
import { Text, useType } from '../../src/ui/text';
import { useAccent, usePalette, useStatus } from '../../src/ui/theme-context';

/**
 * An App's own page: what it is, how it stands, and the way in. Data tables,
 * schedules, webhooks, the API and deployments are managed on the web.
 */
export default function ManageAppScreen() {
  const { id, slug } = useLocalSearchParams<{ id: string; slug?: string }>();
  // Where the window has room, every App sits beside this page and a row
  // shows another App's page here, in place.
  const shown = useLinkedId(id, slug).id ?? undefined;
  const show = (app: AppSummary) =>
    router.setParams({ id: app.id, slug: app.slug });
  const c = usePalette();
  // The list too keeps clear of a side inset (the vertical bar, a notch).
  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: c.ground }}
      edges={['left', 'right']}
    >
      <ListDetail
        list={<AppSwitcher current={shown} onSelect={show} undeployed />}
      >
        <ManageApp key={id} id={id} slug={slug} />
      </ListDetail>
    </SafeAreaView>
  );
}

function ManageApp({ id, slug }: { id: string; slug?: string }) {
  const { api, origin } = useSession();
  const accent = useAccent();
  const c = usePalette();
  const hue = useStatus();
  const type = useType();
  const [problem, setProblem] = useState<string | null>(null);
  const linked = useLinkedId(id, slug);
  const query = useQuery({
    queryKey: [origin, 'app', linked.id],
    queryFn: ({ signal }) => api!.app(linked.id!, signal),
    enabled: Boolean(api && linked.id),
  });
  const workspace = useQuery({
    queryKey: [origin, 'workspace'],
    queryFn: ({ signal }) => api!.workspace(signal),
    enabled: Boolean(api),
  });
  const pull = usePullToRefresh(useIsFocused(), () =>
    Promise.all([query.refetch(), workspace.refetch()]),
  );
  const data = query.data;
  // A failed refresh keeps what was already loaded.
  const failure = linked.error ?? (data ? null : query.error);
  if (failure)
    return (
      <View style={{ flex: 1, padding: 16, backgroundColor: c.ground }}>
        <Notice
          tone="danger"
          title="Couldn’t load this app"
          detail={errorText(failure)}
          action={{
            label: 'Try again',
            onPress: () => {
              linked.retry();
              void query.refetch();
            },
          }}
        />
      </View>
    );
  if (!data) return <Busy label="Loading app" />;
  const pinned =
    workspace.data?.appPins.some((pin) => pin.appId === data.id) ?? false;
  return (
    <PageRoot nested>
      <ScrollView
        {...pageScrollProps}
        style={{ flex: 1 }}
        contentContainerStyle={{
          ...readable,
          paddingHorizontal: 20,
          paddingTop: 8,
          paddingBottom: 32,
        }}
        refreshControl={
          <RefreshControl
            refreshing={pull.refreshing}
            onRefresh={pull.onRefresh}
            tintColor={accent.fill}
          />
        }
      >
        <ResourceHeader
          name={data.name}
          seed={data.id}
          iconPath={data.iconPath}
          description={data.description || 'An App on your Hatch instance.'}
          status={data.status}
          pinned={pinned}
        />
        <View style={{ marginTop: 20, gap: 12 }}>
          <Button
            size="large"
            fullWidth
            label="Open"
            accessibilityHint={`Opens ${data.name}`}
            onPress={() =>
              router.push({
                pathname: '/apps/[id]',
                params: { id: data.id, slug: data.slug },
              })
            }
          />
          {query.error ? (
            <Notice
              tone="danger"
              title="Couldn’t refresh"
              detail={errorText(query.error)}
              action={{
                label: 'Try again',
                onPress: () => void query.refetch(),
              }}
            />
          ) : null}
        </View>
        <SectionLabel>At a glance</SectionLabel>
        <Facts
          items={[
            ['Status', statusText(data.status)],
            ['Updated', when(data.updatedAt)],
            ['Created', when(data.createdAt)],
          ]}
        />
        <SectionLabel>Manage</SectionLabel>
        <Group>
          <ListRow
            title="Manage on the web"
            detail="Data, schedules, webhooks, API and deployments"
            leading={
              // iOS: a Settings-style tile; Material: the list icon alone.
              <GlyphTile
                glyph="browser"
                tone={byLook({ ios: 'fill', android: 'muted' })}
              />
            }
            accessibilityHint="Opens this App’s management page in the browser"
            onPress={() => {
              setProblem(null);
              void WebBrowser.openBrowserAsync(
                `${origin}/app/${encodeURIComponent(data.slug)}/manage`,
              ).catch((error: unknown) => setProblem(errorText(error)));
            }}
          />
        </Group>
        {problem ? (
          <Text
            accessibilityRole="alert"
            style={[type.small, { color: hue.danger.ink, marginTop: 8 }]}
          >
            {problem}
          </Text>
        ) : null}
        <Text
          selectable
          style={[type.mono, { marginTop: 12, paddingHorizontal: 4 }]}
        >
          {data.slug} · {data.id}
        </Text>
      </ScrollView>
    </PageRoot>
  );
}
