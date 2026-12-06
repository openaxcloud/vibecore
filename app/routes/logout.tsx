import {
  redirect,
  type ActionFunctionArgs,
  type ClientActionFunctionArgs,
  type LoaderFunctionArgs,
} from 'react-router';
import { apiRequest, clearSessionCookie } from '~/lib/enterprise-api.server';

import { firstIdea, notifyFirstIdeaLogout } from '~/lib/first-idea';

export async function clientAction({ serverAction }: ClientActionFunctionArgs) {
  firstIdea.current = null;

  try {
    return await serverAction<typeof action>();
  } catch (result) {
    if (result instanceof Response && result.headers.get('Location') === '/login') {
      notifyFirstIdeaLogout();
    }

    throw result;
  }
}

export async function action({ request }: ActionFunctionArgs) {
  try {
    await apiRequest(request, '/auth/logout', { method: 'POST' });
  } catch {
    // Clear the browser session even if the API is unavailable or the token is already invalid.
  }

  return redirect('/login', { headers: { 'Set-Cookie': clearSessionCookie() } });
}

export async function loader(_args: LoaderFunctionArgs) {
  /*
   * Logout must be a POST (see the action) so it can't be triggered by CSRF —
   * a GET that clears the session lets `<img src="/logout">` or a cross-site link
   * force-sign-out any visitor. A bare GET here just sends the user to /login
   * WITHOUT touching their session.
   */
  return redirect('/login');
}
