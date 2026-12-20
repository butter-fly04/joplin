// Empty stub for optional/native packages pulled in transitively by the
// renderer bundle (canvas, sharp, onnxruntime-node, @huggingface/transformers).
// Their features are unavailable in Phase 2 (see plan known-broken list);
// importing them must not crash module evaluation.
export const verbose = () => {
	throw new Error('sqlite3 native module is not available in the Tauri renderer (Phase 2)');
};
export default {};
