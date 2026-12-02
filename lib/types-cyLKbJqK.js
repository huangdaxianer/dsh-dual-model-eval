//#region src/types.ts
const comparisonEventNames = /* @__PURE__ */ new Set([
	"dual-eval/run-start",
	"dual-eval/worker-start",
	"dual-eval/worker-progress",
	"dual-eval/worker-end",
	"dual-eval/run-end",
	"dual-eval/adopted"
]);
/** Normalize records written by this release and the migrated legacy event names. */
function comparisonEvent(event) {
	if (!event.type.startsWith("plugin:")) return event;
	const name = event.type.slice(7);
	return comparisonEventNames.has(name) ? {
		...event,
		type: name
	} : event;
}
//#endregion
export { comparisonEvent as t };

//# sourceMappingURL=types-cyLKbJqK.js.map