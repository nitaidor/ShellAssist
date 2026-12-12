/**
 * ShellAssist Update Checker Service
 * Compares semantic versioning (SemVer) against GitHub Releases,
 * extracts formatted in-app release notes, and manages retries/cooldowns.
 */

export const GITHUB_RELEASES_OWNER = 'nitaidor';
export const GITHUB_RELEASES_REPO = 'ShellAssist';

export const AUTO_CHECK_SUCCESS_COOLDOWN_MS = 12 * 60 * 60 * 1000;
export const AUTO_CHECK_FAILURE_COOLDOWN_MS = 60 * 1000;
export const DEFAULT_AUTO_CHECK_RETRY_DELAYS_MS = [2000, 5000];
const UPDATE_FETCH_TIMEOUT_MS = 10000;

export const cleanVersion = (v) => (v || '').trim().replace(/^v/i, '');

export const formatVersionTag = (raw) => {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  return /^v/i.test(trimmed) ? `v${trimmed.slice(1)}` : `v${trimmed}`;
};

export const parseSemVerParts = (raw) => {
  if (!raw) return null;
  const cleaned = String(raw)
    .trim()
    .replace(/^v/i, '')
    .split(/[-+]/)[0]
    .trim();
  if (!cleaned) return null;

  const segments = cleaned.split('.');
  const parsed = [];
  for (const part of segments) {
    if (!/^\d+$/.test(part)) return null;
    const num = Number.parseInt(part, 10);
    if (!Number.isFinite(num) || num < 0) return null;
    parsed.push(num);
  }
  return parsed.length > 0 ? parsed : null;
};

export const isVersionTag = (tag) => {
  if (!tag) return false;
  const trimmed = String(tag).trim();
  return /^v/i.test(trimmed) && parseSemVerParts(trimmed) !== null;
};

/**
 * Compares two semantic version strings.
 * Returns:
 *   1 if v1 > v2
 *  -1 if v1 < v2
 *   0 if v1 == v2
 */
export const compareVersions = (v1, v2) => {
  const p1 = parseSemVerParts(v1) || cleanVersion(v1).split(/[-+]/)[0].split('.').map(n => parseInt(n, 10) || 0);
  const p2 = parseSemVerParts(v2) || cleanVersion(v2).split(/[-+]/)[0].split('.').map(n => parseInt(n, 10) || 0);
  const len = Math.max(p1.length, p2.length);

  for (let i = 0; i < len; i++) {
    const n1 = p1[i] || 0;
    const n2 = p2[i] || 0;
    if (n1 > n2) return 1;
    if (n1 < n2) return -1;
  }
  return 0;
};

export const isRemoteNewer = (remoteTag, currentVersionName) => {
  if (!isVersionTag(remoteTag)) return false;
  const remoteParts = parseSemVerParts(remoteTag);
  const currentParts = parseSemVerParts(currentVersionName);
  if (!remoteParts || !currentParts) return false;

  const len = Math.max(remoteParts.length, currentParts.length);
  for (let i = 0; i < len; i++) {
    const n1 = remoteParts[i] || 0;
    const n2 = currentParts[i] || 0;
    if (n1 > n2) return true;
    if (n1 < n2) return false;
  }
  return false;
};

export const formatReleaseDisplayTitle = (rawName, tagName) => {
  const trimmed = (rawName || '').trim();
  let cleaned = trimmed;

  const prefixMatch = trimmed.match(/^ShellAssist\b/i);
  if (prefixMatch) {
    cleaned = trimmed
      .slice(prefixMatch[0].length)
      .replace(/^[\s\-\u2013\u2014:]+/, '')
      .trim();
  }

  if (cleaned) return cleaned;

  const versionNumber = cleanVersion(tagName);
  return versionNumber ? `Version ${versionNumber}` : 'Release';
};

const WHATS_NEW_HEADING_REGEX = /^##\s*What's New in Version.*$/im;
const DOWNLOADS_HEADING_REGEX = /^##\s*Downloads\b.*$/im;

export const extractReleaseNotes = (body) => {
  if (!body || !String(body).trim()) return 'No release notes available.';
  const normalized = String(body).replace(/\r\n/g, '\n');

  const startMatch = WHATS_NEW_HEADING_REGEX.exec(normalized);
  let section = startMatch ? normalized.slice(startMatch.index) : normalized;

  const endMatch = DOWNLOADS_HEADING_REGEX.exec(section);
  if (endMatch) {
    section = section.slice(0, endMatch.index);
  }

  let trimmed = section.trim();
  while (trimmed.endsWith('---')) {
    trimmed = trimmed.slice(0, -3).trimEnd();
  }
  return trimmed || 'No release notes available.';
};

export const formatPublishedDate = (publishedAt) => {
  if (!publishedAt) return null;
  const date = new Date(publishedAt);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  });
};

export const buildReleaseNotesItems = (releases) => {
  if (!Array.isArray(releases) || releases.length === 0) return [];

  return releases
    .filter(r => r && !r.draft && isVersionTag(r.tag_name))
    .sort((a, b) => compareVersions(b.tag_name, a.tag_name))
    .map(release => ({
      tag: formatVersionTag(release.tag_name),
      title: formatReleaseDisplayTitle(release.name, release.tag_name),
      publishedDateLabel: formatPublishedDate(release.published_at),
      notesMarkdown: extractReleaseNotes(release.body)
    }));
};

/**
 * Resolves update availability and preloaded release notes from a raw GitHub Releases payload.
 */
export const resolveUpdateCheckFromReleases = (currentVersion, releases) => {
  const cleanCurrent = cleanVersion(currentVersion);

  if (!Array.isArray(releases) || releases.length === 0) {
    return {
      status: 'up-to-date',
      currentVersion: cleanCurrent,
      latestVersion: cleanCurrent,
      newerReleases: [],
      pastReleases: []
    };
  }

  // Strict v* rule: only consider non-draft releases that start with 'v'/'V' and valid numeric SemVer segments
  const validReleases = releases
    .filter(r => r && !r.draft && isVersionTag(r.tag_name))
    .sort((a, b) => compareVersions(b.tag_name, a.tag_name));

  const pastReleases = buildReleaseNotesItems(validReleases);

  if (validReleases.length === 0) {
    return {
      status: 'up-to-date',
      currentVersion: cleanCurrent,
      latestVersion: cleanCurrent,
      newerReleases: [],
      pastReleases: []
    };
  }

  const latest = validReleases[0];
  const latestClean = cleanVersion(latest.tag_name);
  const hasNewerVersion = isRemoteNewer(latest.tag_name, cleanCurrent);
  const newerReleases = hasNewerVersion
    ? pastReleases.filter(item => isRemoteNewer(item.tag, cleanCurrent))
    : [];

  return {
    status: hasNewerVersion ? 'update-available' : 'up-to-date',
    currentVersion: cleanCurrent,
    latestVersion: latestClean,
    rawTag: formatVersionTag(latest.tag_name),
    releaseName: formatReleaseDisplayTitle(latest.name, latest.tag_name),
    releaseUrl:
      latest.html_url ||
      `https://github.com/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}/releases/tag/${encodeURIComponent(
        latest.tag_name
      )}`,
    publishedAt: latest.published_at || '',
    newerReleases,
    pastReleases
  };
};

/**
 * Checks GitHub repository releases for a newer release with a strict v* version tag.
 * @param {string} currentVersion - The current app version from package.json (e.g. "1.5.0")
 */
export const checkForUpdates = async (currentVersion) => {
  const cleanCurrent = cleanVersion(currentVersion);

  // Instant offline check if browser/device reports disconnected
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      status: 'error',
      currentVersion: cleanCurrent,
      error: 'No internet connection'
    };
  }

  let releases = null;

  // 1. In Electron Desktop: route through Main Process IPC (Zero CORS restrictions, direct network, clean bypass of browser cache)
  if (typeof window !== 'undefined' && window.electronAPI && typeof window.electronAPI.checkForUpdates === 'function') {
    const ipcRes = await window.electronAPI.checkForUpdates();
    if (!ipcRes.ok) {
      return {
        status: 'error',
        currentVersion: cleanCurrent,
        error: ipcRes.error || 'Failed to check for updates'
      };
    }
    releases = ipcRes.releases;
  } else {
    // 2. Web / WebView Fallback: Simple GET request with cache-busting timestamp (NO custom headers that trigger CORS preflight)
    const controller = new AbortController();
    let timeoutId = null;
    try {
      const timestamp = Date.now();
      const url = `https://api.github.com/repos/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}/releases?per_page=100&_t=${timestamp}`;
      const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
          controller.abort();
          const timeoutErr = new Error('Connection timed out');
          timeoutErr.name = 'TimeoutError';
          reject(timeoutErr);
        }, UPDATE_FETCH_TIMEOUT_MS);
      });

      const res = await Promise.race([
        fetch(url, {
          cache: 'no-store',
          headers: {
            'Accept': 'application/vnd.github+json'
          },
          signal: controller.signal
        }),
        timeoutPromise
      ]);

      if (!res.ok) {
        throw new Error(`GitHub API returned status ${res.status}`);
      }

      releases = await res.json();
    } catch (err) {
      const errName = err && err.name ? err.name : '';
      const isTimeout = errName === 'AbortError' || errName === 'TimeoutError';
      const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
      let errorMessage = (err && err.message) || 'Failed to check for updates';
      if (isTimeout) {
        errorMessage = 'Connection timed out';
      } else if (isOffline || errorMessage === 'Failed to fetch') {
        errorMessage = 'Failed to fetch';
      }

      return {
        status: 'error',
        currentVersion: cleanCurrent,
        error: errorMessage
      };
    } finally {
      if (timeoutId !== null) clearTimeout(timeoutId);
    }
  }

  return resolveUpdateCheckFromReleases(cleanCurrent, releases);
};

/**
 * Creates a resilient background/foreground update check controller with retry backoff,
 * 12-hour success / 60-second failure cooldowns, and session-scoped dismissal tracking.
 */
export const createAutoUpdateController = ({
  performCheck,
  isModalOpen,
  onUpdateAvailable,
  clockMs = () => Date.now(),
  retryDelaysMs = DEFAULT_AUTO_CHECK_RETRY_DELAYS_MS
}) => {
  let lastSuccessfulAutoCheckMs = 0;
  let lastFailedAutoCheckMs = 0;
  let dismissedVersionTag = null;
  let autoCheckInProgress = false;
  let runToken = 0;
  let cancelSleep = null;

  const cancellableWait = (ms, myToken) =>
    new Promise((resolve) => {
      if (myToken !== runToken) {
        resolve(false);
        return;
      }
      let settled = false;
      const finish = (completed) => {
        if (settled) return;
        settled = true;
        cancelSleep = null;
        clearTimeout(timer);
        resolve(completed);
      };
      const timer = setTimeout(() => finish(true), ms);
      cancelSleep = () => finish(false);
    });

  const cancelAutoCheck = () => {
    runToken += 1;
    if (cancelSleep) cancelSleep();
    autoCheckInProgress = false;
  };

  const checkOnForegroundIfNeeded = async () => {
    if (isModalOpen()) return;

    const now = clockMs();
    if (
      lastSuccessfulAutoCheckMs > 0 &&
      now - lastSuccessfulAutoCheckMs < AUTO_CHECK_SUCCESS_COOLDOWN_MS
    ) {
      return;
    }
    if (
      lastFailedAutoCheckMs > 0 &&
      now - lastFailedAutoCheckMs < AUTO_CHECK_FAILURE_COOLDOWN_MS
    ) {
      return;
    }
    if (autoCheckInProgress) return;

    autoCheckInProgress = true;
    const myToken = ++runToken;
    const maxAttempts = 1 + retryDelaysMs.length;

    try {
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (myToken !== runToken || isModalOpen()) return;

        let succeeded = false;
        let result = null;
        try {
          result = await performCheck();
          if (result && result.status !== 'error') {
            succeeded = true;
          }
        } catch {
          succeeded = false;
        }

        if (myToken !== runToken) return;

        if (succeeded && result) {
          lastSuccessfulAutoCheckMs = clockMs();
          lastFailedAutoCheckMs = 0;
          const latestTag = formatVersionTag(result.rawTag || result.latestVersion || '');
          if (
            result.status === 'update-available' &&
            !isModalOpen() &&
            (!latestTag || dismissedVersionTag !== latestTag)
          ) {
            onUpdateAvailable(result);
          }
          return;
        }

        if (attempt < retryDelaysMs.length) {
          const waited = await cancellableWait(retryDelaysMs[attempt], myToken);
          if (!waited || myToken !== runToken) return;
        } else {
          lastFailedAutoCheckMs = clockMs();
        }
      }
    } finally {
      if (myToken === runToken) {
        autoCheckInProgress = false;
      }
    }
  };

  return {
    checkOnForegroundIfNeeded,
    cancelAutoCheck,
    recordManualCheckSuccess: () => {
      lastSuccessfulAutoCheckMs = clockMs();
      lastFailedAutoCheckMs = 0;
    },
    recordDismissedVersion: (versionTag) => {
      const formatted = formatVersionTag(versionTag);
      if (formatted) {
        dismissedVersionTag = formatted;
      }
    },
    dispose: cancelAutoCheck
  };
};
