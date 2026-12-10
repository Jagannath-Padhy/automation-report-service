import { saveActionData } from "../../../services/actionDataService";
import { loadSaveSpec } from "../../../utils/specLoader";

/**
 * Saves a request payload under its step's action_id instead of `context.action`, using
 * the save-spec of `context.action`. For the Out_of_Stock(Error_code) flow, whose two
 * select/on_select pairs share `context.action` (see FLOW_OUT_OF_STOCK in selectChecks).
 * Mirrors saveFromElement (src/utils/specLoader.ts), which always keys on context.action.
 */
export async function saveByActionId(
  payload: any,
  sessionID: string,
  flowId: string,
  actionId: string
): Promise<void> {
  try {
    const context = payload?.context;
    const transactionId: string | undefined = context?.transaction_id;
    const domainKey = (context?.domain || "").split(":").pop() || "";
    const action: string = context?.action || "";
    const version: string | undefined = context?.version || context?.core_version;
    if (transactionId && domainKey && version && action) {
      const spec = loadSaveSpec(domainKey, version, action);
      await saveActionData(sessionID, flowId, transactionId, actionId, payload, spec);
    }
  } catch (_) {}
}
