# GameVault backend + database

This version turns the GameVault prototype into a real server-backed app:

- PostgreSQL database for users, products, seller submissions, conversations, and messages
- Seller registration/login
- Owner login with a server-side owner role
- Seller ↔ owner chat stored in PostgreSQL and shared between devices
- Owner-only product inventory management
- Owner-only seller inbox
- Product photo upload (PNG/JPG/WEBP/GIF, max 3 MB)
- Public customers never get the owner inbox UI

## Run locally with Docker

1. Install Docker Desktop.
2. In this folder, copy `.env.example` to `.env` and change the owner password and JWT secret.
3. Run:

```bash
docker compose up --build
```

4. Open `http://localhost:3000`.
5. Create a seller account from Account.
6. Use the owner email/password from `.env` with the OWNER button.

## Database

The app creates the tables from `schema.sql` automatically on startup.

## Important for a real public deployment

The chat is now truly database-backed: two different devices connected to the same deployed server/database share messages. You still need to deploy this project to a server and set a persistent PostgreSQL database.

For production, put product photos in object storage (such as an S3-compatible bucket) instead of local disk, and set HTTPS so secure cookies are used. Use strong secrets and change the example owner password.
