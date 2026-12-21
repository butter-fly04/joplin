// `electron-updater` stub for the Tauri renderer bundle (Phase 4
// replaces it with tauri-plugin-updater in AutoUpdaterService).
export const autoUpdater: any = {
	on: (_event: string, _handler: any) => autoUpdater,
	once: (_event: string, _handler: any) => autoUpdater,
	checkForUpdates: async () => null,
	checkForUpdatesAndNotify: async () => null,
	downloadUpdate: async () => undefined,
	quitAndInstall: () => undefined,
	setFeedURL: (_options: any) => undefined,
};
export default { autoUpdater };
