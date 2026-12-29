/**
 * App sessions (`apps.*` and `widgets.*` of `docs/platform-ui-host.md`): one
 * same-origin frame per session.
 *
 * A frame shows inside the element of the view the UI attaches it to, so the
 * UI's menus and dialogs lie above it. While no view shows it, it waits on a
 * shelf: laid out, so the App goes on, but unseen. Moving a frame loads it
 * again, except with `moveBefore` (Chrome 133, Firefox 144). A browser without
 * it (Safari) gets no shelf: a frame is made in the first view that shows it,
 * and a move loads the App again at the route it was on.
 */
import type { WidgetUnits } from '../../../sdk-internal/app/src/native-surface';
import {
  HOST_EVENTS,
  type AppsAttachResponse,
  type AppsClosedReason,
  type AppsOpenErrorCode,
  type AppsOpenRequest,
  type AppsOpenResponse,
  type PageOpenRequest,
} from '../../../packages/hatch-platform-ui/app/host/contract';
import { MAX_DEEP_LINK_FRAGMENT } from '../../../packages/hatch-platform-ui/app/core/shared/deep-link.gen';
import { followAppSteps } from './app-steps';
import { listenForKeys } from './keys';
import type { AppLink, AppReports, SurfaceTheme } from './links/link';
import { linkPage } from './links/page';
import { isPlayerPage, linkPlayer } from './links/player';
import { linkWidget, widgetPage } from './links/widget';
import type { NativeComponentView } from './player';
import { listenForPresses } from './press';

type AppSession = {
  id: string;
  /** What `apps.open` finds a running session by. */
  key: string;
  request: AppsOpenRequest;
  frame: HTMLIFrameElement;
  /** Its view is beside a screen. */
  beside: boolean;
  /** The document in the frame the link belongs to. */
  document: Document | null;
  link: AppLink | null;
  route: string;
  /** The frame loads because the host put it somewhere: what arrives is the
   * App's own first page. */
  placed: boolean;
  title: string | null;
  view: HTMLElement | null;
  /** On screen. */
  visible: boolean;
  /** It was on screen before. */
  seen: boolean;
  units: WidgetUnits | undefined;
  /** `apps.open` answered with this session: the UI knows it. */
  opened: boolean;
  answer: Promise<AppsOpenResponse>;
  /** Answers `apps.open`; later calls change nothing. */
  settle: (answer: AppsOpenResponse) => void;
};

/** An App that has not said it started by then shows as it is. */
export const APP_START_MS = 60_000;

const SLUG = /^[A-Za-z0-9_-]{1,191}$/;

export type Apps = {
  open(request: AppsOpenRequest | PageOpenRequest): Promise<AppsOpenResponse>;
  attach(
    sessionId: string,
    viewId: string,
    beside?: boolean,
  ): Promise<AppsAttachResponse>;
  close(sessionId: string): void;
  /** Ends every session: the user signed out. */
  endAll(): void;
  units(sessionId: string, units: WidgetUnits): void;
  refresh(sessionId: string, requestId: string): void;
  theme(theme: SurfaceTheme): void;
  /** The factory of the UI's `HatchAppSurface` views. */
  view(): NativeComponentView;
  /** Stops listening to the browser. */
  dispose(): void;
};

export function createApps(options: {
  event: (name: string, payload: unknown) => void;
  theme: () => SurfaceTheme;
  /** The title of the App on screen, `null` while none is. One beside a
   * screen leaves the title to that. */
  onTitle: (title: string | null) => void;
  /** The user pressed inside a frame shown in `view`. */
  onPress: (view: HTMLElement, event: PointerEvent) => void;
  /** The instance refused a frame: the session may have ended. */
  onRefused: () => void;
  /** Whether a frame keeps its document when it moves. */
  keepsFrames?: boolean;
}): Apps {
  const { event } = options;
  const keepsFrames = options.keepsFrames ?? 'moveBefore' in Element.prototype;
  const sessions = new Map<string, AppSession>();
  const views = new Map<string, HTMLElement>();
  /** `apps.attach` calls that came before their view knew its id. */
  const waiting = new Map<string, { sessionId: string; attach: () => void }>();
  /** The Apps on screen, the one shown last at the end. */
  const onScreen = new Set<AppSession>();
  const run = crypto.randomUUID();
  let count = 0;

  const steps = followAppSteps(
    () =>
      [...onScreen].filter(({ beside }) => !beside).at(-1)?.frame
        .contentWindow ?? null,
  );

  const shelf = document.createElement('div');
  shelf.inert = true;
  // Through the CSSOM: `style-src 'self'` refuses style attributes.
  Object.assign(shelf.style, {
    position: 'fixed',
    inset: '0',
    visibility: 'hidden',
    pointerEvents: 'none',
    zIndex: '-1',
  });
  document.body.append(shelf);

  const showTitle = () => {
    const shown = [...onScreen].filter((session) => !session.beside).at(-1);
    options.onTitle(shown ? (shown.title ?? shown.request.name) : null);
  };
  /** Whether the session may take the user to another App. From off screen
   * it would pull them out of what they do; an App may do it as it opens. */
  const mayOpen = ({ request, seen, visible }: AppSession) =>
    visible || (!request.widget && !seen);
  const setVisible = (session: AppSession, visible: boolean) => {
    if (session.visible === visible) return;
    session.visible = visible;
    session.seen ||= visible;
    session.link?.mayOpen?.(mayOpen(session));
    // A widget counts as shown to itself as long as it runs.
    if (session.request.widget) return;
    session.link?.visible?.(visible);
    if (visible) onScreen.add(session);
    else onScreen.delete(session);
    showTitle();
  };
  /** Follows whether a view is on screen: the section it is in may hide with
   * the view still in it, laid out without a size. An empty view in the
   * window still counts as intersecting, and tells no change, so its size is
   * watched as well. */
  const inWindow = new Set<Element>();
  const look = (view: Element) => {
    const { width, height } = view.getBoundingClientRect();
    const visible = inWindow.has(view) && width > 0 && height > 0;
    for (const session of sessions.values())
      if (session.view === view) setVisible(session, visible);
  };
  const crossing = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) inWindow.add(target);
      else inWindow.delete(target);
      look(target);
    }
  });
  const sizes = new ResizeObserver((entries) => {
    for (const { target } of entries) look(target);
  });
  const unwatch = (view: Element) => {
    crossing.unobserve(view);
    sizes.unobserve(view);
    inWindow.delete(view);
  };
  /** Reports where the view is now, also one already watched. */
  const watch = (view: Element) => {
    unwatch(view);
    crossing.observe(view);
    sizes.observe(view);
  };

  const fail = (code: AppsOpenErrorCode, message: string) => ({
    error: { code, message },
  });

  const end = (session: AppSession, reason: AppsClosedReason | null) => {
    if (sessions.get(session.id) !== session) return;
    setVisible(session, false);
    sessions.delete(session.id);
    onScreen.delete(session);
    session.link?.close();
    session.frame.remove();
    session.settle(fail('closed', 'The App was closed.'));
    // They answer that the session is gone.
    for (const one of waiting.values())
      if (one.sessionId === session.id) one.attach();
    if (reason && session.opened)
      event(HOST_EVENTS.appsClosed, { sessionId: session.id, reason });
  };

  /** Gives up a session whose App did not open, or stopped. */
  const lose = (
    session: AppSession,
    code: AppsOpenErrorCode,
    message: string,
  ) => {
    session.settle(fail(code, message));
    // An open that failed has said so already.
    end(session, 'crashed');
  };

  const place = (session: AppSession, parent: HTMLElement) => {
    const { frame } = session;
    if (frame.parentNode === parent) return;
    if (keepsFrames && frame.isConnected && parent.isConnected)
      parent.moveBefore(frame, null);
    else {
      // It loads now. A web widget's address names its size, which may have
      // changed since.
      const { request, units } = session;
      const src =
        request.widget && units
          ? address({ ...request, widget: { ...request.widget, units } })
          : null;
      if (src && !frame.isConnected) frame.src = src;
      session.placed = true;
      parent.append(frame);
    }
  };

  /** A widget reports once `apps.open` has answered: the UI knows a session
   * by the id in that answer. */
  const reportsOf = (session: AppSession): AppReports => {
    const { id: sessionId } = session;
    const live = () => sessions.get(sessionId) === session;
    const say = (name: string, payload: object) =>
      void session.answer.then(() =>
        setTimeout(() => {
          if (live()) event(name, { sessionId, ...payload });
        }),
      );
    return {
      route(route) {
        if (route === session.route) return;
        session.route = route;
        // The App reopens where it was all the same: only a link has a limit.
        if (!session.request.widget)
          say(HOST_EVENTS.appsRoute, {
            route: route.length > MAX_DEEP_LINK_FRAGMENT ? '' : route,
          });
      },
      title(title) {
        session.title = title;
        if (session.visible) showTitle();
      },
      open(slug, route) {
        if (mayOpen(session)) say(HOST_EVENTS.appsNavigate, { slug, route });
      },
      started() {
        session.settle({ sessionId, presentation: 'embedded' });
        if (session.request.widget) say(HOST_EVENTS.widgetsStarted, {});
      },
      ended(message) {
        console.warn(`Hatch: ${session.request.slug} stopped: ${message}`);
        lose(session, 'start_failed', message);
      },
      refreshable: (supported) =>
        say(HOST_EVENTS.widgetsRefreshable, { supported }),
      refreshed: (requestId, ok) =>
        say(HOST_EVENTS.widgetsRefreshed, { requestId, ok }),
    };
  };

  /** What the frame's answer from the instance says about the App. */
  const refusal = (win: Window): [AppsOpenErrorCode, string] | null => {
    const [navigation] = win.performance.getEntriesByType('navigation');
    // Absent in older browsers: the frame then shows what the instance said.
    const status = (navigation as PerformanceNavigationTiming | undefined)
      ?.responseStatus;
    if (status === 401 || win.location.pathname === '/login') {
      // Also for a page the App went to: the user may be signed out.
      options.onRefused();
      return ['package_unavailable', 'The instance refused the App.'];
    }
    if (status === 404) return ['not_deployed', 'The App has no frontend.'];
    return status && status >= 400
      ? ['package_unavailable', `The App did not arrive (HTTP ${status}).`]
      : null;
  };

  /** A document has loaded in the frame: the first, or another in its
   * place (the App loaded itself again, or the frame moved). */
  const connect = (session: AppSession) => {
    const { frame, request } = session;
    const win = frame.contentWindow;
    let doc: Document | null = null;
    try {
      doc = frame.contentDocument;
      if (!win || !doc || win.location.href === 'about:blank') doc = null;
      else if (doc === session.document) return;
    } catch {
      // Its window shows another origin.
    }
    const { placed } = session;
    if (!win || !doc) {
      // Another origin's page is there now: nothing to talk to.
      session.link?.close();
      session.link = null;
      if (frame.contentDocument !== null) return;
      session.placed = false;
      if (request.runtime === 'web' && !request.widget)
        // The App may have led there at once, to sign in. The browser's own
        // page for a failed load looks the same, and says what happened.
        session.settle({ sessionId: session.id, presentation: 'embedded' });
      else if (placed)
        lose(session, 'package_unavailable', 'The App did not arrive.');
      return;
    }
    // A page an open App went to may say what it likes.
    const refused = refusal(win);
    if (refused && placed) return lose(session, ...refused);
    session.document = doc;
    session.link?.close();
    session.link = null;
    // Another document without a move: the App loaded itself again, and is
    // where its own address says.
    session.placed = false;
    listenForPresses(doc, (press) => {
      if (session.view) options.onPress(session.view, press);
    });
    listenForKeys(doc, () =>
      session.view
        ? { view: session.view, reserved: session.request.reserved ?? [] }
        : null,
    );
    if (!request.widget) steps.follow(win);
    const reports = reportsOf(session);
    if (isPlayerPage(doc))
      session.link = linkPlayer(
        win,
        {
          // A widget has no route.
          route: request.widget ? '' : session.route,
          theme: options.theme(),
          visible: session.visible || !!request.widget,
          mayOpen: mayOpen(session),
          units: session.units,
        },
        reports,
      );
    else if (request.runtime === 'native')
      // Its live deployment is no longer native, or its page is broken.
      return lose(session, 'package_unavailable', 'The App has no player.');
    else if (request.widget)
      session.link = linkWidget(win, session.units, reports);
    else
      session.link = linkPage(win, doc, placed ? session.route : null, reports);
    // A player says when its App started; any other page shows now.
    if (request.widget || request.runtime === 'web')
      session.settle({ sessionId: session.id, presentation: 'embedded' });
  };

  const address = (request: AppsOpenRequest): string | null => {
    const app = `/app/${encodeURIComponent(request.slug)}/embed/`;
    const { widget } = request;
    if (!widget) return app;
    if (request.runtime === 'native')
      return `${app}?surface=${encodeURIComponent(request.surface)}`;
    return widget.dashboardId
      ? widgetPage(widget.dashboardId, widget.instanceId, widget.units)
      : null;
  };

  /** Takes an App that runs to `route`. */
  const take = (session: AppSession, route: string, src: string) => {
    const { frame } = session;
    if (frame.isConnected && frame.contentDocument === null) {
      // Another site's page is in it: the App's own, at the route, takes its
      // place, and its entry in the tab's history.
      session.route = route;
      session.placed = true;
      frame.contentWindow?.location.replace(new URL(src, location.href).href);
    } else if (route !== session.route) {
      session.route = route;
      session.link?.navigate?.(route);
    }
  };

  const start = (key: string, request: AppsOpenRequest, src: string) => {
    const id = `web-${run}-${(count += 1)}`;
    const frame = document.createElement('iframe');
    frame.title = request.name;
    // As on the React Desk: a widget that misbehaves cannot take the page
    // away, open windows or block it. No isolation: the origin is the same.
    if (request.widget)
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    Object.assign(frame.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      border: '0',
    });
    frame.src = src;
    let settle: AppSession['settle'] = () => undefined;
    const answer = new Promise<AppsOpenResponse>((resolve) => {
      settle = resolve;
    });
    const session: AppSession = {
      id,
      key,
      request,
      frame,
      document: null,
      link: null,
      route: request.route,
      placed: true,
      title: null,
      view: null,
      beside: false,
      visible: false,
      seen: false,
      units: request.widget?.units,
      opened: false,
      answer,
      settle(result) {
        // Only the first answer counts.
        settle(result);
        void answer.then((first) => {
          session.opened = 'sessionId' in first;
        });
      },
    };
    sessions.set(id, session);
    frame.addEventListener('load', () => connect(session));
    const shown: AppsOpenResponse = { sessionId: id, presentation: 'embedded' };
    if (keepsFrames) {
      shelf.append(frame);
      const timer = setTimeout(() => session.settle(shown), APP_START_MS);
      void answer.then(() => clearTimeout(timer));
    } else session.settle(shown);
    return session;
  };

  const unknown = (sessionId: string) => !sessions.has(sessionId);

  return {
    open(request) {
      if (request.surface === 'page' || !('slug' in request))
        // Its pages are pages of this browser: `url.open` goes there.
        return Promise.resolve(
          fail('unsupported_runtime', 'Pages open in the browser.'),
        );
      const src = SLUG.test(request.slug) ? address(request) : null;
      if (!src)
        return Promise.resolve(
          fail('not_found', 'The request names no App this host can open.'),
        );
      const key = [
        request.appId,
        request.surface,
        request.widget?.instanceId ?? '',
      ].join('\n');
      for (const session of sessions.values())
        if (session.key === key) {
          // Of the deployment it opens again in.
          session.request = { ...session.request, reserved: request.reserved };
          if (request.route || request.home) take(session, request.route, src);
          return session.answer;
        }
      return start(key, request, src).answer;
    },

    attach(sessionId, viewId, beside = false) {
      return new Promise((resolve) => {
        const attach = () => {
          waiting.delete(viewId);
          const session = sessions.get(sessionId);
          const view = views.get(viewId);
          if (!session || !view) return resolve({ attached: false });
          if (session.view && session.view !== view) unwatch(session.view);
          session.view = view;
          session.beside = beside;
          showTitle();
          place(session, view);
          watch(view);
          resolve({ attached: true });
        };
        if (views.has(viewId) || unknown(sessionId)) attach();
        else waiting.set(viewId, { sessionId, attach });
      });
    },

    close(sessionId) {
      const session = sessions.get(sessionId);
      if (session) end(session, null);
    },

    endAll() {
      for (const session of sessions.values()) end(session, 'signed_out');
    },

    units(sessionId, units) {
      const session = sessions.get(sessionId);
      if (!session) return;
      session.units = units;
      session.link?.units?.(units);
    },

    refresh(sessionId, requestId) {
      sessions.get(sessionId)?.link?.refresh?.(requestId);
    },

    theme(theme) {
      for (const session of sessions.values()) session.link?.theme?.(theme);
    },

    dispose: steps.dispose,

    view() {
      const element = document.createElement('div');
      let viewId: string | null = null;
      return {
        element,
        setProp(name, value) {
          if (name !== 'viewId' || typeof value !== 'string') return;
          if (viewId !== null) views.delete(viewId);
          viewId = value;
          views.set(viewId, element);
          waiting.get(viewId)?.attach();
        },
        destroy() {
          if (viewId !== null) views.delete(viewId);
          unwatch(element);
          // The App outlives the view.
          for (const session of sessions.values()) {
            if (session.view !== element) continue;
            session.view = null;
            setVisible(session, false);
            if (keepsFrames) place(session, shelf);
            else {
              session.route = session.link?.route?.() ?? session.route;
              session.link?.close();
              session.link = null;
              session.frame.remove();
            }
          }
        },
      };
    },
  };
}
