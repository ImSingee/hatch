/**
 * Settings for `agent-browser`, the browser the Agent looks at and operates
 * test Apps with, in every command of a Run. They keep what an App's page
 * loads on the platform's own origin; they do not confine the Agent, whose
 * commands have the network anyway.
 */

/** A browser nobody used for this long ends; the next command starts one. */
const IDLE_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * The name the browser knows a platform on plain HTTP by. Its own may be one
 * browsers only open over HTTPS: `app`, the service name in our
 * docker-compose.yml, is such a top-level domain (HSTS preload). A page under
 * `localhost` also counts as secure, as it does on the HTTPS address people
 * open Apps at.
 */
const PLAIN_HTTP_HOST = 'hatch.localhost';

export function agentBrowserEnv(platformOrigin: string): NodeJS.ProcessEnv {
  const url = new URL(platformOrigin);
  const { hostname } = url;
  const renamed = url.protocol === 'http:';
  if (renamed) url.hostname = PLAIN_HTTP_HOST;
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return {
    // Where `hatch app test link` links to.
    HATCH_CLI_BROWSER_URL: url.origin,
    AGENT_BROWSER_ALLOWED_DOMAINS: url.hostname,
    // The domain list ignores ports, so everything but the platform's own
    // address, loopback included, goes to a proxy that is not there.
    AGENT_BROWSER_PROXY: 'http://127.0.0.1:1',
    AGENT_BROWSER_PROXY_BYPASS: `<-loopback>;${url.hostname}:${port}`,
    ...(renamed
      ? {
          AGENT_BROWSER_ARGS: `--host-resolver-rules=MAP ${PLAIN_HTTP_HOST} ${hostname}`,
        }
      : {}),
    AGENT_BROWSER_IDLE_TIMEOUT_MS: String(IDLE_TIMEOUT_MS),
    // The image pins the browser; the check only asks an outside service.
    AGENT_BROWSER_NO_VERSION_CHECK: '1',
  };
}
