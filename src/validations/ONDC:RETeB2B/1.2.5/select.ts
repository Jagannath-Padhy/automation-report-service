import { TestResult, Payload } from "../../../types/payload";
import { DomainValidators } from "../../shared/domainValidator";
import { saveFromElement } from "../../../utils/specLoader";
import { getActionData } from "../../../services/actionDataService";
import { saveByActionId } from "./saveByActionId";
import { validateItemPricing, validateSelectAgainstCatalog } from "./commonChecks";
import {
  validateSelectProvider,
  validateSelectItems,
  validateSelectLocationRefs,
  validateSelectOffers,
  validateSelectFulfillmentLocation,
  validateCustomerIdentification,
  validateCityConsistency,
  validateMinimumOrderValue,
  validateRetrySelectAgainstOutOfStock,
  FLOW_OUT_OF_STOCK,
  ACTION_ID_OOS_FIRST_SELECT,
  ACTION_ID_OOS_REJECTION,
  ACTION_ID_OOS_RETRY_SELECT,
} from "./selectChecks";

export default async function select(
  element: Payload,
  sessionID: string,
  flowId: string,
  actionId: string,
  usecaseId?: string
): Promise<TestResult> {
  const result = await DomainValidators.retEB2BSelect(element, sessionID, flowId, actionId, usecaseId);

  try {
    const message = element?.jsonRequest?.message;
    const order = message?.order;

    validateItemPricing(order?.items, result, "select");
    validateSelectProvider(order, result);
    validateSelectItems(order, result);
    validateSelectLocationRefs(order, result);
    validateSelectOffers(order, result);
    validateSelectFulfillmentLocation(order, result);
    validateCustomerIdentification(order, "select", result, { requireOrganizationName: true });

    const context = element?.jsonRequest?.context;
    const txnId = context?.transaction_id as string | undefined;
    if (txnId) {
      const onSearchData = await getActionData(sessionID, flowId, txnId, "on_search");
      validateSelectAgainstCatalog(message, onSearchData, result);
      validateCityConsistency(context, onSearchData, result);
      validateMinimumOrderValue(order, onSearchData, result);

      // The retry select of Out_of_Stock(Error_code) must respect the rejection it follows,
      // read under the rejection's own action_id (see FLOW_OUT_OF_STOCK in selectChecks).
      if (flowId === FLOW_OUT_OF_STOCK && actionId === ACTION_ID_OOS_RETRY_SELECT) {
        const rejection = await getActionData(sessionID, flowId, txnId, ACTION_ID_OOS_REJECTION);
        validateRetrySelectAgainstOutOfStock(order, rejection, result);
      }
    }
  } catch (_) {}

  await saveFromElement(element, sessionID, flowId, "jsonRequest");
  // The rejection's quantity check reads the first select under its own action_id.
  if (flowId === FLOW_OUT_OF_STOCK && actionId === ACTION_ID_OOS_FIRST_SELECT) {
    await saveByActionId(element?.jsonRequest, sessionID, flowId, ACTION_ID_OOS_FIRST_SELECT);
  }
  return result;
}
