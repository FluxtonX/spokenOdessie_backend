# Environment Variables for Spoken Odyssey Backend

## Required Variables

### Database
```
DATABASE_URL="postgresql://user:password@localhost:5432/spokenodyssey"
```

### Firebase
```
FIREBASE_PROJECT_ID="your-firebase-project-id"
FIREBASE_CLIENT_EMAIL="your-firebase-client-email"
FIREBASE_PRIVATE_KEY="your-firebase-private-key"
FIREBASE_STORAGE_BUCKET="your-firebase-storage-bucket"
```

### Frontend URL
```
FRONTEND_URL="https://spokenodyssey.com"
```
**Note:** Set this to your production domain. For local development, it defaults to `http://localhost:3000`.

### AWS SNS (for notifications)
```
AWS_SNS_TOPIC_ARN="arn:aws:sns:us-east-1:123456789012:family-invitations"
AWS_ACCESS_KEY_ID="your-aws-access-key"
AWS_SECRET_ACCESS_KEY="your-aws-secret-key"
AWS_REGION="us-east-1"
```

### Server Configuration
```
PORT=5001
NODE_ENV="production"
ADMIN_EMAIL="designated-admin@example.com"
ADMIN_PASSWORD="a-long-unique-admin-password"
JWT_SECRET="a-long-random-secret-value"
```

`ADMIN_EMAIL` and `ADMIN_PASSWORD` are the credentials for the separate admin dashboard. They do not require a user account in the app database. Keep both values only in the backend runtime environment; never expose them as `NEXT_PUBLIC_*` variables.

### Support inbox
```
SUPPORT_EMAIL="support@spokenodyssey.com"
SUPPORT_PORTAL_URL="https://spokenodyssey.com"
ADMIN_DASHBOARD_URL="https://spoken-odyssey-dashboard.vercel.app"
SUPPORT_OUTBOX_ENCRYPTION_KEY="a-stable-random-secret-at-least-32-characters-long"
```
`SUPPORT_EMAIL` receives new ticket notices and falls back to `ADMIN_EMAIL`. The outbox key encrypts queued support emails and guest access links; keep it stable. If it is omitted, the backend currently derives the key from `JWT_SECRET`.

## Local Development Example

For local development, create a `.env` file with:

```env
DATABASE_URL="postgresql://postgres:password@localhost:5432/spokenodyssey_dev"
FIREBASE_PROJECT_ID="dev-project"
FIREBASE_CLIENT_EMAIL="dev@example.com"
FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
FIREBASE_STORAGE_BUCKET="dev-bucket.appspot.com"
FRONTEND_URL="http://localhost:3000"
PORT=5001
NODE_ENV="development"
```

## Production Example

For production:

```env
DATABASE_URL="postgresql://user:password@production-db.example.com:5432/spokenodyssey"
FIREBASE_PROJECT_ID="spokenodyssey-prod"
FIREBASE_CLIENT_EMAIL="firebase-adminsdk@spokenodyssey-prod.iam.gserviceaccount.com"
FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
FIREBASE_STORAGE_BUCKET="spokenodyssey-prod.appspot.com"
FRONTEND_URL="https://spokenodyssey.com"
AWS_SNS_TOPIC_ARN="arn:aws:sns:us-east-1:123456789012:family-invitations"
AWS_ACCESS_KEY_ID="AKIA..."
AWS_SECRET_ACCESS_KEY="..."
AWS_REGION="us-east-1"
PORT=5001
NODE_ENV="production"
```
