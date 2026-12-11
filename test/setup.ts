// Point every test (and the shared Kysely client) at the test database.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
// Route tests sign their requests with this; it never needs to match a real Vapi credential.
process.env.VAPI_SERVER_SECRET = "test-vapi-secret";
