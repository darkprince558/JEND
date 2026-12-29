# JEND Deployment Guide

While JEND works purely peer-to-peer on local networks out of the box, its true power comes from its cloud infrastructure, which enables NAT traversal (hole punching) across strict firewalls and a seamless web-based receiver for users without the CLI installed.

This document explains how to deploy the supporting AWS infrastructure and the React web frontend.

## 1. AWS Infrastructure (CDK)

JEND uses the AWS Cloud Development Kit (CDK) to provision its backend services. The backend handles:

- **Registry & Discovery:** DynamoDB + Lambda for matching sender/receiver connection offers.
- **Relay (TURN/STUN):** An EC2 instance running `coturn` to relay WebRTC/QUIC traffic when direct P2P is blocked (e.g., symmetric NATs, enterprise firewalls).
- **Authentication:** Amazon Cognito for identity management.
- **Cloud Storage (S3 Mode):** An S3 bucket for temporary, asynchronous file transfers (`--s3` flag).

### Deployment Steps

1. Configure your AWS credentials (`aws configure`).
2. Navigate to the `infra` directory:

   ```bash
   cd infra
   ```

3. Install dependencies and bootstrap the CDK (if this is your first time using CDK in this account/region):

   ```bash
   npm install
   npx cdk bootstrap
   ```

4. Deploy the stack:

   ```bash
   npx cdk deploy
   ```

   This will output the created API Gateway endpoints, Cognito Identity Pool ID, and S3 Bucket name.

### Updating the App Settings

After deployment, you need to update the default identifiers in the JEND Go code if you want to use your custom deployment.
Update the constants in `internal/config/defaults.go`:

- `DefaultIdentityPoolID`
- `DefaultAPIEndpoint`
- `DefaultS3Bucket`

## 2. Web Frontend (React)

JEND includes a React web application (`web/` directory) that acts as a secure, browser-based receiver. This allows senders to share a QR code in their terminal, which the receiver can scan to download the file directly in their browser without installing JEND.

### Development

1. Navigate to the `web` directory:

   ```bash
   cd web
   ```

2. Install Node.js dependencies:

   ```bash
   npm install --legacy-peer-deps
   ```

3. Run the development server:

   ```bash
   npm run dev
   ```

### Building for Production

To build the optimized static bundle:

```bash
npm run build
```

The output will be generated in `web/dist`. You can host these static files on any specialized web host (e.g., Vercel, Netlify, AWS S3 + CloudFront, GitHub Pages).

### Configuration

Ensure the web app points to your deployed AWS infrastructure by updating the `API_ENDPOINT` and `IDENTITY_POOL_ID` constants in `web/src/useSignaling.ts`.

## Browser rooms across server instances

The web project serves WebSocket signaling at `/api/ws`. A single process can run with in-memory rooms. When the host routes requests across processes, clients can see an inactive code even while the sender is waiting. The browser briefly retries ambiguous misses. For reliable pairing across instances, set the server-only `JEND_REDIS_URL` to a dedicated TLS Redis endpoint that supports Lua and Pub/Sub. Keep production and preview stores separate. Never put this value in a browser variable.

The store holds a hash of each room name as a key, random socket identifiers and the mode for up to 270 seconds. Signaling messages use transient Pub/Sub. A disconnected pair closes its room. The data channel carries the files and chat messages. A separate TURN service is still needed for networks that prevent direct connections.

Run `node --test web/test/sharedRooms.test.mjs` with `JEND_TEST_REDIS_URL` pointing at an isolated local Redis or Valkey test instance to exercise 20 concurrent rooms across three independent handlers. The test skips when that variable is absent.

## Managed browser relay

Set the production-only secrets `JEND_TURN_KEY_ID` and `JEND_TURN_SECRET` to the ID and secret of the JEND Cloudflare Realtime TURN key. Rotate them together. Never use a `VITE_` prefix for either secret. The site and hosted WebRTC CLI request 15-minute credentials from `GET /api/turn`. The endpoint sends no permanent secrets to clients and disables caching. Supported routes include TURN over UDP and TURN over TLS on port 443. When credential issuance fails, normal clients keep direct connections available.

The endpoint allows up to 60 credential requests per client IP per minute, 300 per minute overall and 2,000 per day. These limits use shared Redis counters when configured and per-process counters in local development. Redis errors with a configured URL stop new grants. The counters limit credentials, not bytes. Monitor account-wide Realtime traffic separately. Disable issuance by removing the key from the provider and the deployment, then redeploy.

WebRTC CLI tests can set `JEND_RELAY_ONLY=true` and override the issuer with `JEND_TURN_AUTH_URL` on HTTPS or loopback. Direct QUIC and S3 transfers have separate infrastructure. The relay transports encrypted packets and cannot make a connection through a network that denies all supported transports.
