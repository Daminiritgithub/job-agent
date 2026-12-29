/** Sends every /api request to the Worker, which has no public address. */
export const onRequest: PagesFunction<{ API: Fetcher }> = ({ request, env }) =>
  env.API.fetch(new Request(request, { redirect: "manual" }));
