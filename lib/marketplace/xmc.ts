// Server-only. SitecoreAI (XM Cloud) Authoring GraphQL through the Marketplace SDK's server-side client
// (custom authorization): the SDK sends the request to the Edge Platform with the Marketplace headers, scoped to
// the environment named by the Sitecore Context ID. No CM host or automation client is needed for this part.

import { experimental_createXMCClient } from "@sitecore-marketplace-sdk/xmc";
import { requireContextId, requireUserToken } from "./request-auth";

type GraphqlResult = {
  data?: { data?: unknown; errors?: { message?: string }[] };
  error?: unknown;
  response?: Response;
};

export async function marketplaceAuthoring<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const token = requireUserToken();
  const sitecoreContextId = requireContextId();
  const xmc = await experimental_createXMCClient({ getAccessToken: async () => token });

  const res = (await xmc.authoring.graphql({
    body: { query, variables },
    query: { sitecoreContextId },
  })) as GraphqlResult;

  const status = res.response?.status ?? 0;
  if (res.error !== undefined || status >= 400) {
    const detail = typeof res.error === "string" ? res.error : JSON.stringify(res.error ?? {});
    throw new Error(`Authoring API -> ${status || "error"}: ${detail}`);
  }
  const json = res.data ?? {};
  if (json.errors?.length) throw new Error(`Authoring API: ${json.errors.map((e) => e.message).join("; ")}`);
  return json.data as T;
}
