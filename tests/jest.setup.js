const { initDB } = require('../src/database/connection');

beforeAll(async () => {
  if (process.env.SKIP_DB_SETUP === 'true') {
    return;
  }
  const dbName = process.env.DB_NAME || '';
  if (!/test/i.test(dbName)) {
    throw new Error(
      `Refusing to run database tests against non-test DB_NAME='${dbName}'. Set DB_NAME to a *_test database or SKIP_DB_SETUP=true for unit tests.`
    );
  }
  await initDB();
}, 30000);
