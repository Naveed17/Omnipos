// Single source of truth for where Omnipos releases (and auto-updates) live.
// Keep in sync with "build.publish" in package.json — electron-builder bakes
// that into app-update.yml, and the updater below reads these values.
export const RELEASE_OWNER = 'Naveed17';
export const RELEASE_REPO = 'Omnipos';
export const RELEASES_URL = `https://github.com/${RELEASE_OWNER}/${RELEASE_REPO}/releases`;
export const LATEST_RELEASE_API = `https://api.github.com/repos/${RELEASE_OWNER}/${RELEASE_REPO}/releases/latest`;
