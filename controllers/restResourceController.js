const AppError = require('../services/errors');
const { readBody, readId, readQuery } = require('../services/restValidation');

function createRestResourceController(resource, resources) {
  const { name, store, schema, filters, searchField, relations = {} } = resource;

  function listResponse(req, res, rows) {
    const { page, limit, q, filters: criteria } = readQuery(req.query, filters);
    const matching = rows.filter(row =>
      row[searchField].toLowerCase().includes(q) &&
      Object.entries(criteria).every(([key, value]) => row[key] === value)
    );
    const offset = (page - 1) * limit;
    res.json({ items: matching.slice(offset, offset + limit), page, limit, total: matching.length });
  }

  function payload(req) {
    if (req.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Используйте Content-Type: application/json.');
    }
    const data = readBody(req.body, schema, req.method);
    for (const [field, target] of Object.entries(relations)) {
      if (data[field] == null) continue;
      if (!resources[target].store.list().some(row => row.id === data[field])) {
        throw new AppError(400, 'INVALID_REFERENCE', `Связанный ресурс в поле «${field}» не найден.`);
      }
    }
    return data;
  }

  return {
    list: (req, res) => listResponse(req, res, store.list()),
    item: (req, res) => res.json(store.get(readId(req.params.id))),
    create(req, res) {
      const row = store.create(payload(req));
      res.location(`/api/v1/${name}/${row.id}`).status(201).json(row);
    },
    update(req, res) {
      const row = store.get(readId(req.params.id));
      res.json(store.update(row, payload(req)));
    },
    remove(req, res) {
      const row = store.get(readId(req.params.id));
      for (const related of Object.values(resources)) {
        for (const [field, target] of Object.entries(related.relations || {})) {
          if (target === name && related.store.list().some(item => item[field] === row.id)) {
            throw new AppError(409, 'RESOURCE_IN_USE', 'Сначала удалите или разорвите связи с заданиями.');
          }
        }
      }
      store.remove(row);
      res.status(204).end();
    },
    listRelated(req, res, parent, foreignKey) {
      const row = parent.store.get(readId(req.params.id));
      listResponse(req, res, store.list().filter(item => item[foreignKey] === row.id));
    }
  };
}

module.exports = createRestResourceController;
