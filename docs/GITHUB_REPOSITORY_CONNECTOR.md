# GitHub repository connector callback

Check the masked GitHub entry in the admin connector catalog before configuring another OAuth application. An enabled entry with its own client ID and secret takes precedence over the environment configuration. A disabled entry blocks connection. If the catalog is unreadable, the existing resolver can fall back to the environment.

Register the repository connector callback as `https://app.e-code.ai/integrations/oauth/github/callback`. If the connector uses another origin, set `INTEGRATION_GITHUB_REDIRECT_URI` to its registered callback. Keep `GITHUB_REDIRECT_URI` and the sign-in application on the separate `/auth/oauth/github/callback` flow.

Where the catalog already supplies the credentials, verify the generated authorization URL's client ID and redirect URI. Keep its state and authorization code out of logs. If dedicated credentials are missing, stop configuration until an approved API-only credential source is available. Do not populate a shared platform Secret with repository connector credentials.

To suspend the connector, disable its catalog entry and confirm the connect route reports it unavailable. A local disconnect clears stored user credentials. Provider-side revocation and private Git transport require separate verification.
