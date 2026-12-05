const AppError = require('./errors');

function createRestStore() {
  const rows = [];
  let nextId = 1;

  return {
    list: () => rows,
    get(id) {
      const row = rows.find(item => item.id === id);
      if (!row) throw new AppError(404, 'NOT_FOUND', 'Ресурс не найден.');
      return row;
    },
    create(data) {
      const now = new Date().toISOString();
      const row = { id: nextId++, ...data, createdAt: now, updatedAt: now };
      rows.push(row);
      return row;
    },
    update(row, data) {
      if (Object.entries(data).some(([key, value]) => row[key] !== value)) {
        Object.assign(row, data, { updatedAt: new Date().toISOString() });
      }
      return row;
    },
    remove(row) {
      rows.splice(rows.indexOf(row), 1);
    }
  };
}

module.exports = createRestStore;
