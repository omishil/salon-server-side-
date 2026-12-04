# SalonBook Server — REST API

Express.js and MongoDB REST API for the SalonBook salon appointment booking platform. The server handles services, appointments, role-based authorization, Stripe Checkout verification, and Stripe webhook processing.

## Live API

- **Server API:** https://salon-server-lemon.vercel.app
- **Client website:** https://salon-kappa-six.vercel.app

## Repositories

- **Server repository:** https://github.com/omishil/salon-server-side-
- **Client repository:** https://github.com/omishil/salon-assignment-9

## Important Features

- Express REST API for salon services and appointments
- MongoDB persistence using the official MongoDB driver
- Better Auth session-token verification middleware
- Server-side role verification for admin-only and customer-only APIs
- Blocked-user checks on protected APIs
- Service creation, update, activation/deactivation, and deletion
- Appointment booking with time-slot conflict detection
- Appointment confirmation and cancellation rules
- Stripe Checkout session support
- Signed Stripe webhook handling for:
  - `checkout.session.completed`
  - `checkout.session.async_payment_succeeded`
  - `checkout.session.async_payment_failed`
  - `checkout.session.expired`
- Webhook-only payment status: the webhook is the single writer of transaction and appointment payment state
- Read-only payment status verification (`POST /payments`) that never changes payment state
- Idempotent transaction updates using a unique Stripe session ID
- Serverless deployment support for Vercel

## Technology Stack

- **Runtime:** Node.js
- **Framework:** Express.js 5
- **Database:** MongoDB
- **Payments:** Stripe
- **Authentication integration:** Better Auth session tokens
- **Deployment:** Vercel serverless functions
- **Other:** CORS, dotenv

## Installation

```bash
git clone https://github.com/omishil/salon-server-side-.git
cd salon-server-side-
npm install
```

## How to Run the Project Locally

1. Create a `.env` file in the project root. See [Required Environment Variables](#required-environment-variables).
2. Start the API in development mode:

```bash
npm run dev
```

Or start it normally:

```bash
npm start
```

The API runs on `http://localhost:5000` by default. Use `PORT` to change it.

3. Start the client application from the client repository and point `SALON_API_URL` to `http://localhost:5000`.

## Required Environment Variables

Only variable names are listed here. Never commit real values.

| Variable | Purpose |
| --- | --- |
| `MONGODB_USER` | MongoDB database user |
| `MONGODB_PASS` | MongoDB database password |
| `STRIPE_SECRET_KEY` | Stripe secret key used to verify Checkout sessions and create webhook events |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhook signing secret |
| `PORT` | Local server port (optional, defaults to `5000`) |

The client repository requires its own environment variables, including `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `BETTER_AUTH_DB`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, `STRIPE_SECRET_KEY`, and `SALON_API_URL`.

## Stripe Webhook Setup

### Local development

Run the Express server, then forward Stripe events with the Stripe CLI:

```bash
stripe login
stripe listen --forward-to localhost:5000/stripe/webhook
```

Copy the signing secret printed by the Stripe CLI into `.env` as `STRIPE_WEBHOOK_SECRET`, then restart the server.

Trigger test events:

```bash
stripe trigger checkout.session.completed
stripe trigger checkout.session.expired
```

### Production

Create a Stripe webhook endpoint pointing to:

```text
https://salon-server-lemon.vercel.app/stripe/webhook
```

Subscribe to:

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`
- `checkout.session.async_payment_failed`
- `checkout.session.expired`

Copy the production signing secret into the deployed server environment as `STRIPE_WEBHOOK_SECRET`.

The webhook route is registered before `express.json()` and uses `express.raw()` so Stripe can verify the original request body. The webhook is the single source of truth for payment state: `POST /payments` is read-only and never marks an appointment as paid.

## API Endpoints

### Public

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/` | API health check |
| `GET` | `/services` | List services, optionally filtered by `status` |
| `GET` | `/appointments/availability` | Get booked time slots for a service and date |
| `POST` | `/stripe/webhook` | Stripe webhook receiver |

### Authenticated

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/appointments` | List the signed-in customer's appointments |
| `PATCH` | `/appointments/:id/cancel` | Cancel an owned pending appointment |
| `POST` | `/payments` | Read-only payment status check (the webhook records payments) |

### Customer only

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/appointments` | Submit an appointment request |

### Admin only

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/services` | Create a service |
| `PATCH` | `/services/:id` | Update a service |
| `PATCH` | `/services/:id/status` | Activate or deactivate a service |
| `DELETE` | `/services/:id` | Delete a service |
| `GET` | `/appointments/all` | List all appointment requests |
| `PATCH` | `/appointments/:id/confirm` | Confirm a pending appointment |
| `PATCH` | `/appointments/:id/admin-cancel` | Cancel a pending or confirmed appointment |

Protected endpoints require:

```text
Authorization: Bearer <better-auth-session-token>
```

## Database Collections

| Collection | Purpose |
| --- | --- |
| `user`, `session`, `account` | Better Auth authentication data |
| `salon` | Salon services |
| `appointments` | Appointment requests and status |
| `transactions` | Stripe payment records |

## Deployment

The project is deployed as a Vercel serverless Express application. The Vercel entry point re-exports the Express app from `index.js`, and the database connection is initialized per request.

## Admin Evaluation

A pre-created admin account is used for evaluation. The admin email and password are provided separately in the assignment submission.
