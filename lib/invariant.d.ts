import { SessionEvent } from "@deepseek-ai/dsh-session";
//#region src/invariant.d.ts
/** Check persisted comparison ordering without attaching to the removed invariants service. */
declare function validateComparisonLog(events: readonly SessionEvent[]): void;
//#endregion
export { validateComparisonLog };
//# sourceMappingURL=invariant.d.ts.map