# Secret Santa, Sorted

Exclusion-safe Secret Santa draws and blind dropout repair powered by AWS.

## AWS Services Used

1. **AWS SAM** (`template.yaml`) — Defines and deploys the serverless stack.
2. **Amazon API Gateway (HTTP API)** — Exposes `POST /draw`, `GET /reveal`, and `POST /dropout`.
3. **AWS Lambda** (`src/core.js`) — Runs the exclusion-safe shuffler and blind dropout repair (`direct-splice` and `safe-swap`).
4. **Amazon DynamoDB** (`SecretSantaGroups`) — Stores per-group assignments keyed by `groupId` and `giverId`.
5. **Amazon SNS** (`SecretSantaDropoutAlerts`) — Alerts only the affected giver(s) when a participant drops out.
6. **Amazon S3** (`secret-santa-wishlists-*`) — Archives wishlist snapshots.
7. **AWS Cedar** (`policies.cedar`) — Enforces token-based blind reveal access (`principal.token == resource.ownerToken`).
8. **PartyRock** — Linked in the UI (`https://partyrock.aws`) for quick gift ideas under ₹500.

## Quickstart

### Option 1: Open the UI directly
Open [public/index.html](public/index.html) in Chrome.

### Option 2: Run the local server
```bash
npm start
```
Serves the UI at `http://localhost:3000` and exposes `POST /draw`, `GET /reveal`, and `POST /dropout`.

### Option 3: LocalStack + AWS CLI
```bash
SERVICES=dynamodb,lambda,apigateway,sns,s3 localstack start
```
