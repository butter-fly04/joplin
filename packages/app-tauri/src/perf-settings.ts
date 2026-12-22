// "Memory & performance" settings section. The values live in the profile's
// settings.json and are read by the Rust side (src-tauri/src/perf.rs) before
// WebKit starts, so every option here needs a restart.

export default async function registerPerfSettings() {
	const { default: Setting, SettingItemType, SettingStorage, SettingSectionSource, AppType } = await import('@joplin/lib/models/Setting');
	const { _ } = await import('@joplin/lib/locale');

	await Setting.registerSection('performance', SettingSectionSource.Default, {
		label: _('Memory & performance'),
		iconName: 'fas fa-microchip',
		description: _('These options trade rendering speed for lower memory use. They apply after restarting the application.'),
	});

	const common = {
		section: 'performance',
		public: true,
		isGlobal: true,
		storage: SettingStorage.File,
		appTypes: [AppType.Desktop],
		needRestart: true,
	};

	await Setting.registerSetting('perf.hardwareAcceleration', {
		...common,
		type: SettingItemType.String,
		isEnum: true,
		value: 'auto',
		label: () => _('Hardware acceleration'),
		description: () => _('Linux only. "Auto" turns GPU compositing off, which saves roughly 200 MB. Choose "On" if scrolling or animations feel slow.'),
		options: () => ({
			auto: _('Auto (recommended)'),
			on: _('On'),
			off: _('Off'),
		}),
	});

	await Setting.registerSetting('perf.jsJit', {
		...common,
		type: SettingItemType.String,
		isEnum: true,
		value: 'balanced',
		label: () => _('JavaScript compiler'),
		description: () => _('"Balanced" disables the most memory-hungry optimising tiers (about 20 MB saved). "Low memory" disables the JIT entirely (about 45 MB saved, startup slightly slower).'),
		options: () => ({
			full: _('Full speed'),
			balanced: _('Balanced (recommended)'),
			off: _('Low memory'),
		}),
	});

	await Setting.registerSetting('perf.mallocTuning', {
		...common,
		type: SettingItemType.Bool,
		value: true,
		label: () => _('Return freed memory to the system sooner'),
		description: () => _('Linux only. Tunes the allocator to hold less unused memory (about 30 MB saved).'),
	});
}
