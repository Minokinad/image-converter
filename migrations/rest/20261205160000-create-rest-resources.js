const { readFile } = require('node:fs/promises');
const path = require('node:path');

module.exports = {
  async up({ sequelize }) {
    const sql = await readFile(path.join(__dirname, '20261205160000-create-rest-resources.sql'), 'utf8');
    await sequelize.transaction(transaction => sequelize.query(sql, { transaction }));
  },
  async down({ sequelize }) {
    await sequelize.transaction(transaction => sequelize.query(
      'DROP TABLE rest_images, rest_batches, rest_presets',
      { transaction }
    ));
  }
};
