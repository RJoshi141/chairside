// Point every test (and the shared Kysely client) at the test database.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
