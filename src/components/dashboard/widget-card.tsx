import {
  ActionIcon,
  Button,
  Skeleton,
  Text,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconChevronRight,
  IconGripVertical,
  IconRefresh,
  IconX,
} from '@tabler/icons-react';
import { Link } from '@tanstack/react-router';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { AppGlyph } from '~components/apps/app-glyph';
import { attachPlatformShortcuts } from '~components/desk/platform-shortcuts';
import { EmptyState } from '~components/page/page';
import { useAppTheme } from '~components/system/use-app-theme';
import { useEventCallback } from '~hooks/use-latest-committed';
import { useI18n } from '~i18n';
import type { DashboardLayoutItem } from '~/lib/dashboard-layout';
import type { GridSize } from '~server/apps/manifest';
import type { DashboardItem } from '~server/dashboards';
import { AppThemeProvider, useAppThemeScope } from '~ui/theme';
import { useNativeWidgetFrame } from './native-widget-frame';
import { useWebWidgetFrame } from './web-widget-frame';
import type { WidgetFrameState } from './widget-frame-state';
import classes from './widget-card.module.css';

type WidgetCardProps = {
  item: DashboardItem;
  geometry: DashboardLayoutItem;
  editing: boolean;
  removeDisabled?: boolean;
  onRemove: () => void;
  /**
   * Monotonic counter bumped by dashboard-wide manual and automatic refreshes.
   * Each new value posts a `refresh` message to a ready widget; the initial
   * value is ignored so a freshly mounted widget isn't refreshed redundantly.
   */
  refreshSignal?: number;
  /**
   * Rendered inside the native app's WebView. The host owns refresh controls,
   * and Open app is a document link that the host intercepts before it loads,
   * so the embedded router and history never change.
   */
  nativeHost?: boolean;
  /**
   * Footprints offered as buttons while editing, for the breakpoint being
   * edited. Fewer than two means the widget is resized with the handle.
   */
  sizes?: GridSize[];
  onSizeChange?: (size: GridSize) => void;
  /** Move by whole grid cells, for keyboard users of the drag handle. */
  onMove?: (dx: number, dy: number) => void;
};

/**
 * One widget on the Desk. A `web` widget's script runs in a frame the card
 * writes; a `native` widget runs from its App's package in the App's player
 * page (`native-widget-frame.ts`), only while the card is on screen.
 */
export function WidgetCard(props: WidgetCardProps) {
  return props.item.runtime === 'native' ? (
    <ThemedWidgetCard {...props} />
  ) : (
    <WebWidgetCard {...props} />
  );
}

function WebWidgetCard(props: WidgetCardProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const frame = useWebWidgetFrame({
    item: props.item,
    geometry: props.geometry,
    frameRef,
  });
  return <WidgetCardView {...props} frame={frame} frameRef={frameRef} />;
}

/**
 * A native widget's card in the theme the user gave its App. It shows once
 * that is known, so it never shows the platform's theme first.
 */
function ThemedWidgetCard(props: WidgetCardProps) {
  const { appId } = props.item;
  const { ready, state } = useAppTheme(appId);
  if (!ready) return null;
  return (
    <AppThemeProvider appId={appId} state={state}>
      <NativeWidgetCard {...props} />
    </AppThemeProvider>
  );
}

function NativeWidgetCard(props: WidgetCardProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const frame = useNativeWidgetFrame({
    item: props.item,
    units: { w: props.geometry.w, h: props.geometry.h },
    frameRef,
    cardRef,
    nativeHost: props.nativeHost ?? false,
  });
  return (
    <WidgetCardView
      {...props}
      frame={frame}
      frameRef={frameRef}
      cardRef={cardRef}
    />
  );
}

/** The card around a widget's frame: its title, actions and states. */
function WidgetCardView({
  item,
  geometry,
  editing,
  removeDisabled = false,
  onRemove,
  refreshSignal = 0,
  nativeHost = false,
  sizes = [],
  onSizeChange,
  onMove,
  frame,
  frameRef,
  cardRef,
}: WidgetCardProps & {
  frame: WidgetFrameState;
  frameRef: RefObject<HTMLIFrameElement | null>;
  cardRef?: RefObject<HTMLElement | null>;
}) {
  const { t } = useI18n();
  const frameFocused = useFrameFocused(frameRef);
  const themeScope = useAppThemeScope();
  const {
    status: effectiveStatus,
    refreshSupported,
    refreshing,
    requestRefresh,
    retry,
    frameKey,
  } = frame;

  // Platform shortcuts keep working while focus is inside the widget. Each
  // srcdoc load is a fresh document, so attach again on every load.
  const getReservedShortcuts = useEventCallback(() => item.reservedShortcuts);
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    let detach: (() => void) | null = null;
    const onLoad = () => {
      detach?.();
      detach = null;
      const win = frame.contentWindow;
      if (!win) return;
      try {
        detach = attachPlatformShortcuts(win, getReservedShortcuts);
      } catch {
        // cross-origin frame
      }
    };
    frame.addEventListener('load', onLoad);
    return () => {
      frame.removeEventListener('load', onLoad);
      detach?.();
    };
  }, [frameKey, frameRef, getReservedShortcuts]);

  // Fan a dashboard-wide manual or automatic refresh out to this widget. Skip
  // the first run so a freshly mounted card isn't refreshed immediately.
  // requestRefresh reads the live status/capability refs, so unsupported or
  // busy widgets are skipped.
  const refreshMounted = useRef(false);
  useEffect(() => {
    if (!refreshMounted.current) {
      refreshMounted.current = true;
      return;
    }
    requestRefresh();
  }, [refreshSignal, requestRefresh]);

  const sizeLabel = (size: GridSize) => `${size.w}×${size.h}`;
  const moveKeys: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };

  return (
    <article
      ref={cardRef}
      className={classes.card}
      {...themeScope}
      data-editing={editing || undefined}
      data-status={effectiveStatus}
      aria-label={item.name}
      aria-busy={effectiveStatus === 'loading' || undefined}
    >
      {editing ? (
        <>
          <Tooltip label={t('dashboard.widget.removeTooltip')} withArrow>
            <ActionIcon
              variant="filled"
              color="dark"
              radius="xl"
              size={30}
              aria-label={t('dashboard.widget.remove')}
              className={`widget-no-drag ${classes.remove}`}
              disabled={removeDisabled}
              onClick={onRemove}
            >
              <IconX size={15} stroke={2.4} />
            </ActionIcon>
          </Tooltip>
          <div className={`widget-drag-handle ${classes.editBar}`}>
            <UnstyledButton
              className={classes.grip}
              aria-label={t('dashboard.widget.move', { name: item.name })}
              aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
              onKeyDown={(event) => {
                const delta = moveKeys[event.key];
                if (!delta || !onMove) return;
                event.preventDefault();
                onMove(...delta);
              }}
            >
              <IconGripVertical size={15} stroke={2} aria-hidden />
              {t('dashboard.widget.drag')}
            </UnstyledButton>
            {sizes.length > 1 ? (
              <fieldset
                aria-label={t('dashboard.widget.size', { name: item.name })}
                className={`widget-no-drag ${classes.sizes}`}
              >
                {sizes.map((size) => {
                  const current =
                    size.w === geometry.w && size.h === geometry.h;
                  return (
                    <UnstyledButton
                      key={sizeLabel(size)}
                      className={classes.size}
                      aria-pressed={current}
                      disabled={removeDisabled}
                      onClick={() => {
                        if (!current) onSizeChange?.(size);
                      }}
                    >
                      {sizeLabel(size)}
                    </UnstyledButton>
                  );
                })}
              </fieldset>
            ) : (
              <span className={classes.sizeReadout}>{sizeLabel(geometry)}</span>
            )}
          </div>
        </>
      ) : null}

      <header className={classes.header}>
        <AppGlyph name={item.appName} seed={item.appId} size="widget" />
        <h2 className={classes.title}>{item.name}</h2>
        {effectiveStatus === 'loading' ? (
          <Text component="span" className={classes.meta}>
            {t('common.loading')}
          </Text>
        ) : null}
        {!editing ? (
          <div className={`widget-no-drag ${classes.actions}`}>
            {!nativeHost && (refreshSupported || refreshing) ? (
              <Tooltip
                label={
                  refreshing
                    ? t('dashboard.widget.refreshing')
                    : t('common.refresh')
                }
                withArrow
              >
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  size="sm"
                  aria-label={t('dashboard.widget.refresh')}
                  aria-busy={refreshing}
                  loading={refreshing}
                  disabled={effectiveStatus !== 'ready'}
                  onClick={requestRefresh}
                  className={classes.refresh}
                >
                  <IconRefresh size={15} />
                </ActionIcon>
              </Tooltip>
            ) : null}
            {nativeHost ? (
              <a
                href={`/app/${encodeURIComponent(item.appSlug)}`}
                className={classes.appLink}
                aria-label={t('dashboard.widget.open', { app: item.appName })}
              >
                <span className={classes.appName}>{item.appName}</span>
                <IconChevronRight size={13} stroke={2.4} aria-hidden />
              </a>
            ) : (
              <Link
                to="/app/$appSlug"
                params={{ appSlug: item.appSlug }}
                className={classes.appLink}
                aria-label={t('dashboard.widget.open', { app: item.appName })}
              >
                <span className={classes.appName}>{item.appName}</span>
                <IconChevronRight size={13} stroke={2.4} aria-hidden />
              </Link>
            )}
          </div>
        ) : null}
      </header>

      {/* The iframe stays laid out under any loading/error overlay so the
          widget's in-frame ResizeObserver measures its real pixel size from the
          first mount (a display:none frame would report 0x0 until shown). */}
      <div
        className={classes.frameContainer}
        data-focused={frameFocused || undefined}
      >
        <iframe
          key={frameKey}
          ref={frameRef}
          src={frame.src}
          // Several Apps can offer a widget of the same name.
          title={t('dashboard.widget.frameTitle', {
            name: item.name,
            app: item.appName,
          })}
          // allow-scripts + allow-same-origin: scripts run and the widget keeps
          // the same-origin session its Connect client needs, while the
          // omitted tokens still block top-navigation and popups. See
          // widgetFrameHtml for why this is a robustness — not hard-security —
          // boundary.
          sandbox="allow-scripts allow-same-origin"
          className={classes.frame}
          data-native={item.runtime === 'native' || undefined}
          data-editing={editing || undefined}
          style={{
            visibility: effectiveStatus === 'ready' ? 'visible' : 'hidden',
          }}
        />
        {effectiveStatus === 'loading' ? (
          <div className={classes.overlay} aria-hidden>
            <div className={classes.skeletonRow}>
              <Skeleton circle height={64} />
              <div className={classes.skeletonLines}>
                <Skeleton height={12} width="70%" radius="sm" />
                <Skeleton height={12} width="45%" radius="sm" />
              </div>
            </div>
            <Skeleton height={10} radius="sm" />
            <Skeleton height={10} width="82%" radius="sm" />
          </div>
        ) : null}
        {effectiveStatus === 'error' ? (
          <div className={classes.overlay} role="alert">
            <EmptyState
              variant="dashed"
              compact
              tone="danger"
              icon={<IconAlertTriangle size={17} stroke={1.8} />}
              title={t('dashboard.widget.errorTitle')}
              actions={
                editing ? null : (
                  <Button
                    type="button"
                    size="compact-sm"
                    variant="default"
                    leftSection={<IconRefresh size={14} stroke={2} />}
                    className="widget-no-drag"
                    onClick={retry}
                  >
                    {t('common.tryAgain')}
                  </Button>
                )
              }
            >
              {t('dashboard.widget.errorBody', { app: item.appName })}
            </EmptyState>
          </div>
        ) : null}
      </div>
    </article>
  );
}

/**
 * Whether keyboard focus is inside the frame. The parent document matches no
 * focus pseudo-class on a frame whose content has focus, so this follows the
 * document's active element: focus entering a frame blurs this window, and
 * focus coming back raises `focusin` here.
 */
function useFrameFocused(frameRef: RefObject<HTMLIFrameElement | null>) {
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () =>
      setFocused(
        frameRef.current !== null &&
          document.activeElement === frameRef.current,
      );
    // The active element changes just after the window's blur event.
    const onBlur = () => {
      clearTimeout(timer);
      timer = setTimeout(update, 0);
    };
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', update);
    document.addEventListener('focusin', update);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', update);
      document.removeEventListener('focusin', update);
    };
  }, [frameRef]);
  return focused;
}
