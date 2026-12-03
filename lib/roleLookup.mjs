export const ROLE_LOOKUP_UNAVAILABLE_MESSAGE = 'Unable to verify your role right now. Please retry shortly.';

// Middleware adapter: preserve the role on success and convert lookup outages to a real HTTP 503 response.
export async function roleLookupForMiddleware(lookup, jsonResponse) {
  try {
    return { role: await lookup(), response: null };
  } catch (cause) {
    return {
      role: null,
      response: jsonResponse({ error: ROLE_LOOKUP_UNAVAILABLE_MESSAGE }, { status: 503 }),
      cause,
    };
  }
}
