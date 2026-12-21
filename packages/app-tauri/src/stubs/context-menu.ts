// Stub for app-desktop's services/electron-context-menu in the Tauri
// bundle. Real context menus are custom JS components in Phase 4.
//
// app-desktop/app.ts loads this with a CommonJS `require(...)` and calls the
// result directly, so it must be `module.exports = fn` (an ESM `export default`
// would make require() return `{ default: fn }`).
const electronContextMenuStub = (_options: unknown) => undefined;
module.exports = electronContextMenuStub;
