# BS Gym Center

A public member-registration site with a password-protected owner dashboard. Registrations are stored in PostgreSQL, so the owner can see them from any device; member data is never stored in the visitor's browser.

## Run locally

Requirements: Node.js 20+ and PostgreSQL.

1. Create a PostgreSQL database.
2. Copy `.env.example` to `.env` and set `DATABASE_URL`, `OWNER_PASSWORD`, and a long random `SESSION_SECRET`.
3. Run `npm install`, then `npm start`.
4. Open <http://localhost:3000>.

The database tables are created automatically when the server starts. Do not use the example password or session secret in a deployed environment.

## Deploy

Deploy this repository as a Node.js web service on a host that provides a persistent PostgreSQL database. Set the service's start command to `npm start` and configure these environment variables in the hosting dashboard:

- `DATABASE_URL`: the PostgreSQL connection string.
- `OWNER_PASSWORD`: a strong, private password for the owner dashboard.
- `SESSION_SECRET`: a random secret of at least 32 characters used to sign login sessions.
- `DATABASE_SSL`: set to `true` if your database provider requires TLS.
- `NODE_ENV`: set to `production` so owner sessions use secure HTTPS-only cookies.
- `PORT`: usually supplied automatically by the hosting provider.

After deployment, share the service's HTTPS URL with members. Anyone can submit a registration; only a person with the owner password can view or manage the member list. Back up the PostgreSQL database using your hosting provider's backup tools.

## Owner dashboard

Select **Owner login** on the home page and sign in with `OWNER_PASSWORD`. The dashboard can search members, confirm payments (which activates or extends a membership), delete registrations, and export a CSV file.
