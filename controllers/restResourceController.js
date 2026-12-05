const AppError = require('../services/errors');
const { readBody, readId, readQuery } = require('../services/restValidation');

function createRestResourceController(name, resource, store) {
  const { schema, filters } = resource;

  function payload(req) {
    if (req.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Используйте Content-Type: application/json.');
    }
    return readBody(req.body, schema, req.method);
  }

  return {
    list: async (req, res) => res.json(await store.list(readQuery(req.query, filters))),
    item: async (req, res) => res.json(await store.get(readId(req.params.id))),
    async create(req, res) {
      const row = await store.create(payload(req));
      res.location(`/api/v1/${name}/${row.id}`).status(201).json(row);
    },
    async update(req, res) {
      const row = await store.update(readId(req.params.id), () => payload(req));
      res.json(row);
    },
    async remove(req, res) {
      await store.remove(readId(req.params.id));
      res.status(204).end();
    },
    async listRelated(req, res, parent, field) {
      const id = readId(req.params.id);
      const query = readQuery(req.query, filters);
      res.json(await store.list(query, { parent, field, id }));
    }
  };
}

module.exports = createRestResourceController;
