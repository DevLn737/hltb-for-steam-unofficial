import { browser } from 'wxt/browser';
import { DEFAULT_SETTINGS, type LookupResult, type RuntimeRequest, type RuntimeResponse } from '../src/core/contracts';
import { withTimeout } from '../src/core/async';
import { detectClientContext } from '../src/core/client-context';
import { isExtensionSettings, isLookupResult, isSettingsResponse } from '../src/core/runtime-validation';
import { extractSteamGamePage, findWidgetPlacement, type SteamGamePage } from '../src/steam/page';
import { SETTINGS_KEY } from '../src/storage/settings';
import { detectLocale } from '../src/ui/i18n';
import { ensureWidgetHost, renderError, renderLoading, renderResult, renderUnavailableResult, WIDGET_ID } from '../src/ui/widget';

async function send(message: RuntimeRequest, timeoutMs: number): Promise<unknown> {
  return await withTimeout(browser.runtime.sendMessage(message) as Promise<unknown>, timeoutMs);
}

interface CardState {
  key: string;
  page: SteamGamePage;
  host: HTMLElement;
  result?: LookupResult;
  retry?: ReturnType<typeof setTimeout>;
}

export default defineContentScript({
  matches: ['https://store.steampowered.com/app/*', 'https://steamcommunity.com/app/*'],
  runAt: 'document_idle',
  main() {
    let current: CardState | undefined;
    let settings = DEFAULT_SETTINGS;
    let settingsChanged = false;
    let snapshotGeneration = 0;
    let scheduled: ReturnType<typeof setTimeout> | undefined;
    const locale = detectLocale();
    const client = detectClientContext(navigator.userAgent);

    const render = ({ host, page, result }: CardState) => {
      if (!host.isConnected) return;
      if (!result) {
        renderLoading(host, locale);
      } else if (result.ok) {
        renderResult(host, result.data, settings, locale, page.artworkUrls, page.backdropUrl, client);
      } else if (result.error === 'not_found') {
        renderUnavailableResult(host, page.title, settings, locale, page.artworkUrls, page.backdropUrl, client);
      } else {
        renderError(host, result.error, page.title, locale, result.diagnostic, client);
      }
    };

    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes[SETTINGS_KEY]) return;
      const { newValue } = changes[SETTINGS_KEY];
      settingsChanged = true;
      settings = isExtensionSettings(newValue) ? newValue : DEFAULT_SETTINGS;
      if (current?.result) render(current);
    });
    const initialSettings = send({ type: 'GET_SETTINGS' }, 3_000).then((response) => {
      if (!settingsChanged && isSettingsResponse(response)) settings = response.settings;
    }).catch(() => undefined);

    const lookupCard = async (card: CardState, canRetry: boolean) => {
      let lookup: unknown;
      try {
        [lookup] = await Promise.all([
          send({
            type: 'GET_GAME_TIMES',
            appId: card.page.appId,
            title: card.page.title,
            client,
          }, 20_000),
          initialSettings,
        ]);
      } catch {
        lookup = undefined;
      }
      if (current !== card) return;
      const result = isLookupResult(lookup) ? lookup : { ok: false, error: 'service_error' } as const;
      card.result = result;
      render(card);
      if (canRetry && !result.ok && (result.error === 'network' || result.error === 'service_error')) {
        card.retry = setTimeout(() => { void lookupCard(card, false); }, 1_000);
      }
    };

    const refresh = () => {
      const page = extractSteamGamePage();
      const placement = findWidgetPlacement();
      if (!page || !placement) {
        document.getElementById(WIDGET_ID)?.remove();
        clearTimeout(current?.retry);
        current = undefined;
        return;
      }
      const key = `${page.appId}:${page.title}:${snapshotGeneration}`;
      const host = ensureWidgetHost(document, placement);
      if (current?.key === key) {
        if (current.host !== host) {
          current.host = host;
          current.page = page;
          render(current);
        }
        return;
      }
      clearTimeout(current?.retry);
      current = { key, host, page };
      render(current);
      void lookupCard(current, true);
    };

    const schedule = () => {
      clearTimeout(scheduled);
      scheduled = setTimeout(refresh, 150);
    };

    void send({ type: 'CHECK_SNAPSHOT_UPDATE' }, 120_000).then((response) => {
      const result = response as RuntimeResponse;
      if (result.ok && 'update' in result && result.update.status === 'updated') {
        snapshotGeneration += 1;
        refresh();
      }
    }).catch(() => undefined);
    refresh();
    const observer = new MutationObserver(schedule);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    window.addEventListener('popstate', schedule);
  },
});
