// Phase 2 stub for `node-notifier` (required at module load by
// services/AlarmServiceDriverNode). Native desktop notifications are a
// Phase 4 feature; evaluating the real package would pull in
// child_process/os/fs probing at import time.
type NotifyCallback = (error: Error | null, response: unknown) => void;

export const notify = (_options: Record<string, unknown>, callback?: NotifyCallback) => {
	callback?.(null, null);
};

export default { notify };
