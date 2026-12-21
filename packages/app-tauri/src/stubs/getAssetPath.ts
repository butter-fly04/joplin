// Replacement for app-desktop/utils/getAssetPath.ts. In Electron it returns a
// path on disk next to the compiled app; a packaged Tauri app has no such
// directory (the frontend is embedded in the binary). Paths under this virtual
// prefix are served from the embedded assets by the `joplin-content://` handler
// (src-tauri/src/content_protocol.rs, APP_ASSET_PREFIX) - the build copies the
// referenced files (gui/note-viewer, ...) into dist for that.
export const APP_ASSET_PREFIX = '/__joplin_app__/';

const getAssetPath = (path: string) => `${APP_ASSET_PREFIX}${path.replace(/^[/\\]+/, '')}`;

export default getAssetPath;
