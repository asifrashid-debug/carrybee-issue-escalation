export const ROLE_LOOKUP_UNAVAILABLE_MESSAGE = 'Unable to verify your role right now. Please retry shortly.';

// A failed role-service request is an availability failure, not evidence that the user has no role.
export async function guardedRoleLookup(lookup) {
  try {
    return { role: await lookup(), status: 200, error: null };
  } catch (cause) {
    return { role: null, status: 503, error: ROLE_LOOKUP_UNAVAILABLE_MESSAGE, cause };
  }
}
