const { databaseUrl } = require('./restDatabase');

module.exports = {
  rest: {
    url: databaseUrl(),
    dialect: 'postgres',
    migrationStorageTableName: 'rest_schema_migrations',
    logging: false
  }
};
