export interface SteamGamePage {
  appId: string;
  title: string;
  artworkUrls: string[];
  backdropUrl: string | null;
}

const STEAM_IMAGE_HOSTS = [
  'steamstatic.com',
  'akamaihd.net',
  'steampowered.com',
];

export function safeSteamArtworkUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value, 'https://store.steampowered.com/');
    const allowed = url.protocol === 'https:' && STEAM_IMAGE_HOSTS.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
    return allowed ? url.href : null;
  } catch {
    return null;
  }
}

function uniqueArtworkUrls(values: Array<string | null | undefined>): string[] {
  return [...new Set(values.map(safeSteamArtworkUrl).filter((value): value is string => value !== null))];
}

export interface WidgetPlacement {
  anchor: Element;
  position: 'before' | 'after';
}

function cleanSteamTitle(value: string): string {
  return value
    .replace(/\s+on Steam$/i, '')
    .replace(/^Save \d+% on /i, '')
    .trim();
}

export function extractSteamGamePage(documentRef: Document = document, url = location.href): SteamGamePage | null {
  const [ , appId, slug] = new URL(url).pathname.match(/\/app\/(\d+)(?:\/([^/]+))?/) ?? [];
  if (!appId) return null;

  const domTitle = documentRef.querySelector<HTMLElement>('.apphub_AppName, #appHubAppName')?.textContent;
  const openGraphTitle = documentRef.querySelector<HTMLMetaElement>('meta[property="og:title"]')?.content;
  let title = cleanSteamTitle(domTitle ?? '') || cleanSteamTitle(openGraphTitle ?? '');
  if (!title && slug) {
    try {
      title = cleanSteamTitle(decodeURIComponent(slug).replace(/_/g, ' '));
    } catch {
      return null;
    }
  }
  if (!title) return null;
  const headerImage = documentRef.querySelector<HTMLImageElement>('.game_header_image_full, .game_header_image')?.currentSrc
    || documentRef.querySelector<HTMLImageElement>('.game_header_image_full, .game_header_image')?.src;
  const openGraphImage = documentRef.querySelector<HTMLMetaElement>('meta[property="og:image"]')?.content;
  const artworkUrls = uniqueArtworkUrls([
    `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/library_600x900_2x.jpg`,
    headerImage,
    openGraphImage,
  ]);
  const backdropUrl = safeSteamArtworkUrl(headerImage || openGraphImage);
  return { appId, title, artworkUrls, backdropUrl };
}

export function findWidgetPlacement(documentRef: Document = document): WidgetPlacement | null {
  const candidates: ReadonlyArray<readonly [string, WidgetPlacement['position']]> = [
    ['.game_area_purchase', 'before'],
    ['.game_area_purchase_game', 'before'],
    ['.apphub_AppName', 'after'],
    ['.apphub_HomeHeader', 'after'],
    ['#appHubAppName', 'after'],
    ['.rightcol', 'before'],
    ['.game_meta_data', 'before'],
  ];
  for (const [selector, position] of candidates) {
    const anchor = documentRef.querySelector(selector);
    if (anchor) return { anchor, position };
  }
  return null;
}
