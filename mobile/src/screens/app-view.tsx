import { useQuery } from '@tanstack/react-query';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useId, useRef, useState } from 'react';
import { BackHandler, Platform, View } from 'react-native';
import {
  appDestination,
  type BrowserDestination,
  type DeepLink,
} from '../core';
import { appRuntime } from '../native/app-runtime';
import { openSurfaceLink } from '../state/deep-links';
import { useNativeAppRuntime } from '../state/native-apps';
import { useSession } from '../state/session';
import { useLinkedId } from '../state/use-linked-id';
import { useWebHistoryBack } from '../state/use-web-history-back';
import { appBack } from '../ui/app-back';
import { AppControls, ClearOfAppBar } from '../ui/app-chrome';
import { NativeAppSurface } from '../ui/native-app-surface';
import { Busy, Notice, errorText } from '../ui/primitives';
import { SecureSurface, type SurfaceHandle } from '../ui/secure-surface';
import { usePalette } from '../ui/theme-context';

/** The platform this app names to the Apps it opens. */
const shellPlatform =
  Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : undefined;

export type AppViewProps = {
  id: string;
  slug?: string;
  entryHash?: string;
  label?: string;
  /**
   * Beside the screen in front, the App brings its own controls (reload,
   * hide, close) instead of the screen's navigation bar and back gesture.
   */
  beside?: { onHide: () => void; onClose: () => void };
};

/**
 * An App: a `native` one on the phone's runtime, any other in a WebView.
 * The App names itself: the shell shows only its controls (`AppControls`),
 * back and reload on its own screen, reload, hide and close beside the
 * screen in front (`BesideLayout`).
 */
export function AppView({ id, slug, entryHash, label, beside }: AppViewProps) {
  const c = usePalette();
  const { api, origin, epoch } = useSession();
  const [attempt, setAttempt] = useState(0);
  // Each screen signs in with its own one-use ticket, even for the same App.
  const screen = useId();
  // Back steps through the App's own pages first, then leaves the screen.
  const surface = useRef<SurfaceHandle>(null);
  const [inPageBack, setInPageBack] = useState(false);
  useWebHistoryBack(!beside && inPageBack, () => surface.current?.goBack());
  const linked = useLinkedId(id, slug);
  const app = useQuery({
    queryKey: [origin, 'app', linked.id],
    queryFn: ({ signal }) => api!.app(linked.id!, signal),
    enabled: Boolean(api && linked.id),
  });
  const appSlug = slug || app.data?.slug;
  // A `native` App runs on the phone's runtime; every other in a WebView.
  const native =
    appRuntime.available && app.data?.runtime === 'native' ? app.data : null;
  const runtime = useNativeAppRuntime();
  // The App answers a back later: by then this screen may have gone, or
  // gone and come back. Each time the screen is focused is a new visit, and
  // an answer counts only on the visit its back started in.
  const visits = useRef(0);
  const visit = useRef<number | null>(null);
  useFocusEffect(
    useCallback(() => {
      visits.current += 1;
      visit.current = visits.current;
      return () => {
        visit.current = null;
      };
    }, []),
  );
  const nativeId = native?.id ?? null;
  // Back on Android, from the back gesture or the row's back button.
  const back = useCallback(() => {
    const started = visit.current;
    void appBack({
      nativeId,
      askApp: (appId) => appRuntime.handleBack(appId),
      isFocused: () => started !== null && visit.current === started,
      canLeave: () => router.canGoBack(),
      leave: () => router.back(),
    });
  }, [nativeId]);
  useFocusEffect(
    useCallback(() => {
      if (beside || !nativeId || Platform.OS !== 'android') return;
      const subscription = BackHandler.addEventListener(
        'hardwareBackPress',
        () => {
          back();
          return true;
        },
      );
      return () => subscription.remove();
    }, [beside, nativeId, back]),
  );
  let destination: BrowserDestination | null = null;
  let invalid: unknown = null;
  try {
    destination = appSlug
      ? appDestination(appSlug, entryHash, shellPlatform)
      : null;
  } catch (error) {
    invalid = error;
  }
  const handoff = useQuery({
    queryKey: [origin, 'browser-handoff', 'app', id, screen, epoch, attempt],
    queryFn: ({ signal }) => api!.createHandoff(signal),
    // Only for a `web` App: a `native` one runs without the browser.
    enabled: Boolean(api && destination && app.data && !native),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const retry = () => {
    linked.retry();
    void app.refetch();
    if (runtime.error) runtime.retry();
    if (native) appRuntime.reload(native.id);
    setAttempt((value) => value + 1);
  };
  // A link to this App's own route moves this page there as a step in its
  // history, so back returns to the page it came from; anything else opens
  // over it.
  const route = (link: DeepLink) => {
    const { target } = link;
    if (
      (link.instance ?? origin) === origin &&
      target.kind === 'app' &&
      target.slug === appSlug
    ) {
      if (native) appRuntime.navigate(native.id, target.hash ?? '');
      else surface.current?.showRoute(target.hash ?? '');
    } else openSurfaceLink(link);
  };
  const data = handoff.data;
  const name = label || app.data?.name || 'App';
  return (
    <View style={{ flex: 1, backgroundColor: c.card }}>
      <AppControls
        onReload={retry}
        onBack={back}
        inPageBack={inPageBack}
        beside={beside}
      />
      {invalid ||
      linked.error ||
      (handoff.error && !native) ||
      (native && runtime.error) ||
      // Which runtime the App needs comes from its description.
      (app.error && !app.data) ? (
        <ClearOfAppBar style={{ flex: 1, backgroundColor: c.ground }}>
          <View style={{ padding: 16 }}>
            <Notice
              tone="danger"
              title="Couldn’t open this app"
              detail={errorText(
                invalid ??
                  linked.error ??
                  (native ? runtime.error : handoff.error) ??
                  app.error,
              )}
              action={{ label: 'Try again', onPress: retry }}
            />
          </View>
        </ClearOfAppBar>
      ) : native && !runtime.ready ? (
        <Busy label={`Opening ${name}`} />
      ) : native ? (
        <NativeAppSurface appId={native.id} route={entryHash} />
      ) : !data || !destination ? (
        <Busy label={`Opening ${name}`} />
      ) : (
        <SecureSurface
          ref={surface}
          key={`${epoch}-${attempt}`}
          origin={origin!}
          handoff={data}
          destination={destination}
          retry={retry}
          onHistoryBack={setInPageBack}
          onRoute={route}
        />
      )}
    </View>
  );
}
